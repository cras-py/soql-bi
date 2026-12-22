use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::CoreError;

/// Standard US Letter Landscape width in PDF points (11 in * 72 pt/in).
pub const LANDSCAPE_PDF_WIDTH_PT: f64 = 792.0;
/// Standard US Letter Landscape height in PDF points (8.5 in * 72 pt/in).
pub const LANDSCAPE_PDF_HEIGHT_PT: f64 = 612.0;
const PDF_MARGIN_PT: f64 = 24.0;

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1A, b'\n'];
const MAX_SNAPSHOT_DIMENSION: u32 = 16_384;
const MAX_SNAPSHOT_BYTES: usize = 64 * 1024 * 1024;
const MAX_REPORT_PDF_PAGES: usize = 100;
const MAX_REPORT_PDF_BYTES: usize = 256 * 1024 * 1024;
const MAX_DATA_URL_PREFIX_LEN: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSnapshotExportResult {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub bytes_written: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportPdfExportResult {
    pub path: String,
    pub page_count: usize,
    pub bytes_written: usize,
}

#[derive(Debug, Clone)]
struct PngHeader {
    width: u32,
    height: u32,
    bit_depth: u8,
    color_type: u8,
    compression_method: u8,
    filter_method: u8,
    interlace_method: u8,
}

enum PdfImagePayload<'a> {
    Jpeg {
        width: u32,
        height: u32,
        components: u8,
        data: &'a [u8],
    },
    FlatePng {
        width: u32,
        height: u32,
        components: u8,
        idat: Vec<u8>,
    },
}

/// Decodes standard Base64 (optionally prefixed with a `data:...;base64,` URL header)
/// in a single streaming pass while enforcing `MAX_SNAPSHOT_BYTES` before full allocation.
pub fn decode_base64(input: &str) -> Result<Vec<u8>, CoreError> {
    decode_base64_with_limit(input, MAX_SNAPSHOT_BYTES)
}

pub(crate) fn decode_base64_with_limit(
    input: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, CoreError> {
    let trimmed = input.trim_start();
    let payload = if trimmed.starts_with("data:") {
        let prefix_end = trimmed
            .char_indices()
            .take_while(|&(i, _)| i < MAX_DATA_URL_PREFIX_LEN)
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        match trimmed[..prefix_end].find(";base64,") {
            Some(idx) => &trimmed[idx + ";base64,".len()..],
            None => {
                return Err(CoreError::Export(
                    "invalid data URL header in image payload".into(),
                ));
            }
        }
    } else {
        trimmed
    };

    let estimated = (payload.len() / 4).saturating_mul(3).min(max_bytes);
    let mut out = Vec::with_capacity(estimated);
    let mut quad = [0u8; 4];
    let mut quad_len = 0usize;
    let mut saw_padding = false;

    for &b in payload.as_bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if saw_padding {
            return Err(CoreError::Export(
                "invalid Base64 padding in image payload".into(),
            ));
        }
        quad[quad_len] = b;
        quad_len += 1;
        if quad_len == 4 {
            let a = decode_b64_digit(quad[0])?;
            let b_val = decode_b64_digit(quad[1])?;
            let emit_len = if quad[2] == b'=' {
                if quad[3] != b'=' {
                    return Err(CoreError::Export(
                        "invalid Base64 padding in image payload".into(),
                    ));
                }
                saw_padding = true;
                1
            } else if quad[3] == b'=' {
                saw_padding = true;
                2
            } else {
                3
            };

            if out.len() + emit_len > max_bytes {
                return Err(CoreError::Export(
                    "snapshot image exceeds 64 MiB safety limit".into(),
                ));
            }

            out.push((a << 2) | (b_val >> 4));
            if emit_len >= 2 {
                let c = decode_b64_digit(quad[2])?;
                out.push((b_val << 4) | (c >> 2));
                if emit_len == 3 {
                    let d = decode_b64_digit(quad[3])?;
                    out.push((c << 6) | d);
                }
            }
            quad_len = 0;
        }
    }

    if quad_len != 0 || out.is_empty() {
        return Err(CoreError::Export(
            "invalid Base64 image payload length".into(),
        ));
    }

    Ok(out)
}

fn decode_b64_digit(b: u8) -> Result<u8, CoreError> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(CoreError::Export(
            "invalid Base64 character in image payload".into(),
        )),
    }
}

fn parse_png_header(bytes: &[u8]) -> Result<PngHeader, CoreError> {
    if bytes.len() < 33 || !bytes.starts_with(&PNG_SIGNATURE) {
        return Err(CoreError::Export(
            "invalid PNG image payload: missing PNG signature or IHDR chunk".into(),
        ));
    }
    if bytes.len() > MAX_SNAPSHOT_BYTES {
        return Err(CoreError::Export(
            "snapshot image exceeds 64 MiB safety limit".into(),
        ));
    }

    let ihdr_len = u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    if ihdr_len != 13 || &bytes[12..16] != b"IHDR" {
        return Err(CoreError::Export(
            "invalid PNG image payload: malformed IHDR chunk".into(),
        ));
    }

    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0
        || height == 0
        || width > MAX_SNAPSHOT_DIMENSION
        || height > MAX_SNAPSHOT_DIMENSION
    {
        return Err(CoreError::Export(format!(
            "invalid PNG dimensions ({width}x{height})"
        )));
    }

    Ok(PngHeader {
        width,
        height,
        bit_depth: bytes[24],
        color_type: bytes[25],
        compression_method: bytes[26],
        filter_method: bytes[27],
        interlace_method: bytes[28],
    })
}

fn validate_png_chunks(
    bytes: &[u8],
    collect_idat: bool,
) -> Result<(PngHeader, Vec<u8>), CoreError> {
    let header = parse_png_header(bytes)?;
    let mut idat = Vec::new();
    let mut pos = 8usize;
    let mut saw_idat = false;
    let mut saw_iend = false;

    while pos + 12 <= bytes.len() {
        let chunk_len =
            u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
                as usize;
        let chunk_type = &bytes[pos + 4..pos + 8];
        let data_start = pos + 8;
        let data_end = data_start
            .checked_add(chunk_len)
            .and_then(|end| end.checked_add(4))
            .ok_or_else(|| CoreError::Export("corrupt PNG chunk length".into()))?;
        if data_end > bytes.len() {
            return Err(CoreError::Export("truncated PNG chunk".into()));
        }
        if chunk_type == b"IDAT" {
            if chunk_len > 0 {
                saw_idat = true;
            }
            if collect_idat {
                idat.extend_from_slice(&bytes[data_start..data_start + chunk_len]);
            }
        } else if chunk_type == b"IEND" {
            saw_iend = true;
            break;
        }
        pos = data_end;
    }

    if !saw_idat || !saw_iend {
        return Err(CoreError::Export(
            "invalid PNG payload: missing IDAT or IEND chunk".into(),
        ));
    }

    Ok((header, idat))
}

fn parse_png_idat_stream(bytes: &[u8]) -> Result<(PngHeader, Vec<u8>), CoreError> {
    let (header, idat) = validate_png_chunks(bytes, true)?;
    if header.bit_depth != 8
        || header.compression_method != 0
        || header.filter_method != 0
        || header.interlace_method != 0
    {
        return Err(CoreError::Export(
            "unsupported PNG encoding for PDF embedding (requires 8-bit non-interlaced PNG)".into(),
        ));
    }
    if header.color_type != 0 && header.color_type != 2 {
        return Err(CoreError::Export(format!(
            "unsupported PNG color type {} for direct PDF embedding; supply an opaque RGB PNG or JPEG",
            header.color_type
        )));
    }
    Ok((header, idat))
}

fn parse_jpeg_dimensions(bytes: &[u8]) -> Result<(u32, u32, u8), CoreError> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return Err(CoreError::Export(
            "invalid JPEG payload: missing SOI marker".into(),
        ));
    }
    if bytes.len() > MAX_SNAPSHOT_BYTES {
        return Err(CoreError::Export(
            "snapshot image exceeds 64 MiB safety limit".into(),
        ));
    }

    let mut pos = 2usize;
    let mut sof_info: Option<(u32, u32, u8)> = None;
    let mut saw_sos = false;

    while pos + 1 < bytes.len() {
        while pos < bytes.len() && bytes[pos] != 0xFF {
            pos += 1;
        }
        while pos < bytes.len() && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }
        let marker = bytes[pos];
        pos += 1;

        // Byte stuffing / standalone markers without a length field
        if matches!(marker, 0x00 | 0x01 | 0xD0..=0xD8) {
            continue;
        }
        if marker == 0xD9 {
            break;
        }
        if marker == 0xDA {
            saw_sos = true;
            break;
        }

        if pos + 2 > bytes.len() {
            return Err(CoreError::Export("truncated JPEG segment".into()));
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > bytes.len() {
            return Err(CoreError::Export("invalid JPEG segment length".into()));
        }

        // Baseline / Extended / Progressive SOF markers
        if matches!(marker, 0xC0..=0xC2) && sof_info.is_none() {
            if seg_len < 8 {
                return Err(CoreError::Export("truncated JPEG SOF segment".into()));
            }
            let precision = bytes[pos + 2];
            let height = u16::from_be_bytes([bytes[pos + 3], bytes[pos + 4]]) as u32;
            let width = u16::from_be_bytes([bytes[pos + 5], bytes[pos + 6]]) as u32;
            let components = bytes[pos + 7];
            if seg_len < 8 + 3 * usize::from(components) {
                return Err(CoreError::Export(
                    "truncated JPEG SOF component table".into(),
                ));
            }
            if precision != 8 || (components != 1 && components != 3) {
                return Err(CoreError::Export(format!(
                    "unsupported JPEG format (precision={precision}, components={components})"
                )));
            }
            if width == 0
                || height == 0
                || width > MAX_SNAPSHOT_DIMENSION
                || height > MAX_SNAPSHOT_DIMENSION
            {
                return Err(CoreError::Export(format!(
                    "invalid JPEG dimensions ({width}x{height})"
                )));
            }
            sof_info = Some((width, height, components));
        }

        pos += seg_len;
    }

    let dims = sof_info.ok_or_else(|| {
        CoreError::Export("invalid JPEG payload: missing SOF dimensions marker".into())
    })?;
    if !saw_sos || !bytes.ends_with(&[0xFF, 0xD9]) {
        return Err(CoreError::Export(
            "invalid JPEG payload: missing scan data or EOI trailer".into(),
        ));
    }

    Ok(dims)
}

fn parse_pdf_image_payload(bytes: &[u8]) -> Result<PdfImagePayload<'_>, CoreError> {
    if bytes.starts_with(&[0xFF, 0xD8]) {
        let (width, height, components) = parse_jpeg_dimensions(bytes)?;
        Ok(PdfImagePayload::Jpeg {
            width,
            height,
            components,
            data: bytes,
        })
    } else if bytes.starts_with(&PNG_SIGNATURE) {
        let (header, idat) = parse_png_idat_stream(bytes)?;
        let components = if header.color_type == 0 { 1 } else { 3 };
        Ok(PdfImagePayload::FlatePng {
            width: header.width,
            height: header.height,
            components,
            idat,
        })
    } else {
        Err(CoreError::Export(
            "unsupported image format for PDF export: expected JPEG or RGB PNG".into(),
        ))
    }
}

/// Encodes a PDF Info text string per PDF 1.4 §3.8.1: literal `(...)` for pure printable ASCII,
/// or a UTF-16BE hex string `<FEFF...>` whenever non-ASCII characters are present.
fn format_pdf_text_string(input: &str) -> String {
    let is_plain_ascii = input.chars().all(|c| c.is_ascii() && !c.is_ascii_control());
    if is_plain_ascii {
        let mut out = String::with_capacity(input.len() + 2);
        out.push('(');
        for ch in input.chars() {
            match ch {
                '\\' => out.push_str("\\\\"),
                '(' => out.push_str("\\("),
                ')' => out.push_str("\\)"),
                c => out.push(c),
            }
        }
        out.push(')');
        out
    } else {
        let mut out = String::with_capacity(6 + input.len() * 4);
        out.push_str("<FEFF");
        let mut utf16_buf = [0u16; 2];
        for ch in input.chars() {
            let safe = if ch.is_control() { ' ' } else { ch };
            for unit in safe.encode_utf16(&mut utf16_buf).iter() {
                use std::fmt::Write as _;
                let _ = write!(out, "{unit:04X}");
            }
        }
        out.push('>');
        out
    }
}

/// Validates and writes a composited high-DPI PNG image directly to `path`.
pub fn write_page_png(
    png_bytes: &[u8],
    path: &Path,
) -> Result<PageSnapshotExportResult, CoreError> {
    let (header, _) = validate_png_chunks(png_bytes, false)?;
    let file = File::create(path)
        .map_err(|err| CoreError::Export(format!("failed to create PNG file: {err}")))?;
    let mut writer = BufWriter::new(file);
    writer
        .write_all(png_bytes)
        .map_err(|err| CoreError::Export(format!("failed to write PNG file: {err}")))?;
    writer
        .flush()
        .map_err(|err| CoreError::Export(format!("failed to flush PNG file: {err}")))?;

    Ok(PageSnapshotExportResult {
        path: path.to_string_lossy().into_owned(),
        width: header.width,
        height: header.height,
        bytes_written: png_bytes.len(),
    })
}

/// Decodes a Base64-encoded PNG (with or without `data:image/png;base64,` prefix) and writes it.
pub fn write_page_png_base64(
    png_base64: &str,
    path: &Path,
) -> Result<PageSnapshotExportResult, CoreError> {
    let bytes = decode_base64(png_base64)?;
    write_page_png(&bytes, path)
}

/// Assembles a self-contained multi-page US Letter Landscape PDF (`792 x 612` pt per page)
/// embedding each provided high-DPI JPEG or RGB/Grayscale PNG snapshot image with
/// aspect-preserving fit. Returns `(pdf_bytes, first_page_width, first_page_height)`.
pub fn build_landscape_pdf_from_images(
    images: &[&[u8]],
    title: &str,
) -> Result<(Vec<u8>, u32, u32), CoreError> {
    if images.is_empty() {
        return Err(CoreError::Export("cannot build PDF with zero pages".into()));
    }
    if images.len() > MAX_REPORT_PDF_PAGES {
        return Err(CoreError::Export(format!(
            "report PDF exceeds {MAX_REPORT_PDF_PAGES}-page safety limit"
        )));
    }

    let mut payloads = Vec::with_capacity(images.len());
    let mut total_stream_bytes = 0usize;
    for image_bytes in images {
        let payload = parse_pdf_image_payload(image_bytes)?;
        let stream_len = match &payload {
            PdfImagePayload::Jpeg { data, .. } => data.len(),
            PdfImagePayload::FlatePng { idat, .. } => idat.len(),
        };
        total_stream_bytes = total_stream_bytes
            .checked_add(stream_len)
            .ok_or_else(|| CoreError::Export("report PDF exceeds 256 MiB safety limit".into()))?;
        if total_stream_bytes > MAX_REPORT_PDF_BYTES {
            return Err(CoreError::Export(
                "report PDF exceeds 256 MiB safety limit".into(),
            ));
        }
        payloads.push(payload);
    }

    let (first_width, first_height) = match &payloads[0] {
        PdfImagePayload::Jpeg { width, height, .. }
        | PdfImagePayload::FlatePng { width, height, .. } => (*width, *height),
    };

    let page_count = payloads.len();
    let info_obj_id = 3 + page_count * 3;
    let total_objects = info_obj_id; // 1..=info_obj_id

    let mut pdf: Vec<u8> = Vec::with_capacity(total_stream_bytes + page_count * 1024 + 1024);
    // PDF 1.4 header with binary comment marker
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let mut offsets: Vec<usize> = Vec::with_capacity(total_objects + 1);
    offsets.push(0); // Object 0 (free entry)

    // 1: Catalog
    offsets.push(pdf.len());
    pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    // 2: Pages
    offsets.push(pdf.len());
    let kids = (0..page_count)
        .map(|i| format!("{} 0 R", 3 + i * 3))
        .collect::<Vec<_>>()
        .join(" ");
    let pages_obj =
        format!("2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {page_count} >>\nendobj\n");
    pdf.extend_from_slice(pages_obj.as_bytes());

    let usable_w = LANDSCAPE_PDF_WIDTH_PT - 2.0 * PDF_MARGIN_PT;
    let usable_h = LANDSCAPE_PDF_HEIGHT_PT - 2.0 * PDF_MARGIN_PT;

    for (idx, payload) in payloads.iter().enumerate() {
        let page_obj_id = 3 + idx * 3;
        let img_obj_id = 4 + idx * 3;
        let content_obj_id = 5 + idx * 3;

        let (img_width, img_height, color_space, filter_dict, stream_bytes): (
            u32,
            u32,
            &'static str,
            String,
            &[u8],
        ) = match payload {
            PdfImagePayload::Jpeg {
                width,
                height,
                components,
                data,
            } => {
                let cs = if *components == 1 {
                    "/DeviceGray"
                } else {
                    "/DeviceRGB"
                };
                (*width, *height, cs, "/Filter /DCTDecode".to_string(), data)
            }
            PdfImagePayload::FlatePng {
                width,
                height,
                components,
                idat,
            } => {
                let cs = if *components == 1 {
                    "/DeviceGray"
                } else {
                    "/DeviceRGB"
                };
                let filter = format!(
                    "/Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors {components} /BitsPerComponent 8 /Columns {width} >>"
                );
                (*width, *height, cs, filter, idat.as_slice())
            }
        };

        let scale = (usable_w / f64::from(img_width)).min(usable_h / f64::from(img_height));
        let draw_w = f64::from(img_width) * scale;
        let draw_h = f64::from(img_height) * scale;
        let draw_x = (LANDSCAPE_PDF_WIDTH_PT - draw_w) / 2.0;
        let draw_y = (LANDSCAPE_PDF_HEIGHT_PT - draw_h) / 2.0;

        let content_stream = format!(
            "q\n0.059 0.090 0.165 rg\n0 0 {LANDSCAPE_PDF_WIDTH_PT:.2} {LANDSCAPE_PDF_HEIGHT_PT:.2} re f\nQ\nq\n{draw_w:.2} 0 0 {draw_h:.2} {draw_x:.2} {draw_y:.2} cm\n/Im0 Do\nQ\n"
        );

        // Page object
        offsets.push(pdf.len());
        let page_obj = format!(
            "{page_obj_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {LANDSCAPE_PDF_WIDTH_PT:.0} {LANDSCAPE_PDF_HEIGHT_PT:.0}] /Resources << /XObject << /Im0 {img_obj_id} 0 R >> >> /Contents {content_obj_id} 0 R >>\nendobj\n"
        );
        pdf.extend_from_slice(page_obj.as_bytes());

        // Image XObject
        offsets.push(pdf.len());
        let img_header = format!(
            "{img_obj_id} 0 obj\n<< /Type /XObject /Subtype /Image /Width {img_width} /Height {img_height} /ColorSpace {color_space} /BitsPerComponent 8 {filter_dict} /Length {} >>\nstream\n",
            stream_bytes.len()
        );
        pdf.extend_from_slice(img_header.as_bytes());
        pdf.extend_from_slice(stream_bytes);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");

        // Page content stream
        offsets.push(pdf.len());
        let content_obj = format!(
            "{content_obj_id} 0 obj\n<< /Length {} >>\nstream\n{content_stream}endstream\nendobj\n",
            content_stream.len()
        );
        pdf.extend_from_slice(content_obj.as_bytes());
    }

    // Document Info dictionary
    offsets.push(pdf.len());
    let title_pdf = format_pdf_text_string(if title.trim().is_empty() {
        "soql-bi Report"
    } else {
        title.trim()
    });
    let info_obj = format!(
        "{info_obj_id} 0 obj\n<< /Title {title_pdf} /Creator (soql-bi) /Producer (soql-bi) >>\nendobj\n"
    );
    pdf.extend_from_slice(info_obj.as_bytes());

    // Cross-reference table
    let xref_offset = pdf.len();
    let xref_header = format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len());
    pdf.extend_from_slice(xref_header.as_bytes());
    for &off in &offsets[1..] {
        let entry = format!("{off:010} 00000 n \n");
        pdf.extend_from_slice(entry.as_bytes());
    }

    let trailer = format!(
        "trailer\n<< /Size {} /Root 1 0 R /Info {info_obj_id} 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
        offsets.len()
    );
    pdf.extend_from_slice(trailer.as_bytes());

    Ok((pdf, first_width, first_height))
}

/// Assembles a self-contained single-page US Letter Landscape PDF (`792 x 612` pt) embedding
/// the provided high-DPI JPEG or RGB/Grayscale PNG snapshot image with aspect-preserving fit.
pub fn build_landscape_pdf_from_image(
    image_bytes: &[u8],
    title: &str,
) -> Result<(Vec<u8>, u32, u32), CoreError> {
    let default_title = if title.trim().is_empty() {
        "soql-bi Report Page"
    } else {
        title
    };
    build_landscape_pdf_from_images(&[image_bytes], default_title)
}

/// Assembles and writes a single-page landscape PDF embedding the provided image to `path`.
pub fn write_page_pdf(
    image_bytes: &[u8],
    title: &str,
    path: &Path,
) -> Result<PageSnapshotExportResult, CoreError> {
    let (pdf_bytes, width, height) = build_landscape_pdf_from_image(image_bytes, title)?;
    let file = File::create(path)
        .map_err(|err| CoreError::Export(format!("failed to create PDF file: {err}")))?;
    let mut writer = BufWriter::new(file);
    writer
        .write_all(&pdf_bytes)
        .map_err(|err| CoreError::Export(format!("failed to write PDF file: {err}")))?;
    writer
        .flush()
        .map_err(|err| CoreError::Export(format!("failed to flush PDF file: {err}")))?;

    Ok(PageSnapshotExportResult {
        path: path.to_string_lossy().into_owned(),
        width,
        height,
        bytes_written: pdf_bytes.len(),
    })
}

/// Decodes a Base64-encoded JPEG or RGB PNG and writes a single-page landscape PDF to `path`.
pub fn write_page_pdf_base64(
    image_base64: &str,
    title: &str,
    path: &Path,
) -> Result<PageSnapshotExportResult, CoreError> {
    let bytes = decode_base64(image_base64)?;
    write_page_pdf(&bytes, title, path)
}

/// Assembles and writes a multi-page landscape PDF (one page per image) to `path`.
pub fn write_report_pdf(
    images: &[&[u8]],
    title: &str,
    path: &Path,
) -> Result<ReportPdfExportResult, CoreError> {
    let (pdf_bytes, _, _) = build_landscape_pdf_from_images(images, title)?;
    let file = File::create(path)
        .map_err(|err| CoreError::Export(format!("failed to create PDF file: {err}")))?;
    let mut writer = BufWriter::new(file);
    writer
        .write_all(&pdf_bytes)
        .map_err(|err| CoreError::Export(format!("failed to write PDF file: {err}")))?;
    writer
        .flush()
        .map_err(|err| CoreError::Export(format!("failed to flush PDF file: {err}")))?;

    Ok(ReportPdfExportResult {
        path: path.to_string_lossy().into_owned(),
        page_count: images.len(),
        bytes_written: pdf_bytes.len(),
    })
}

/// Decodes a list of Base64-encoded JPEG/RGB PNG images and writes a multi-page landscape PDF.
pub fn write_report_pdf_base64(
    images_base64: &[String],
    title: &str,
    path: &Path,
) -> Result<ReportPdfExportResult, CoreError> {
    if images_base64.is_empty() {
        return Err(CoreError::Export("cannot build PDF with zero pages".into()));
    }
    if images_base64.len() > MAX_REPORT_PDF_PAGES {
        return Err(CoreError::Export(format!(
            "report PDF exceeds {MAX_REPORT_PDF_PAGES}-page safety limit"
        )));
    }

    let mut decoded: Vec<Vec<u8>> = Vec::with_capacity(images_base64.len());
    let mut total_bytes = 0usize;
    for b64 in images_base64 {
        let remaining = MAX_REPORT_PDF_BYTES.saturating_sub(total_bytes);
        if remaining == 0 {
            return Err(CoreError::Export(
                "report PDF exceeds 256 MiB safety limit".into(),
            ));
        }
        let bytes = decode_base64_with_limit(b64, MAX_SNAPSHOT_BYTES.min(remaining))?;
        total_bytes += bytes.len();
        decoded.push(bytes);
    }

    let slices: Vec<&[u8]> = decoded.iter().map(Vec::as_slice).collect();
    write_report_pdf(&slices, title, path)
}
