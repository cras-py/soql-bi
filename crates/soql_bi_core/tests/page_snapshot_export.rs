use std::fs;

use soql_bi_core::{
    build_landscape_pdf_from_image, build_landscape_pdf_from_images, write_page_pdf_base64,
    write_page_png, write_page_png_base64, write_report_pdf_base64, CoreError,
    LANDSCAPE_PDF_HEIGHT_PT, LANDSCAPE_PDF_WIDTH_PT,
};

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn png_chunk(chunk_type: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(chunk_type);
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
    out
}

/// Builds a valid uncompressed (stored-block zlib) 2x2 8-bit RGB PNG in pure Rust.
fn make_minimal_rgb_png(width: u32, height: u32) -> Vec<u8> {
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8); // bit depth
    ihdr.push(2); // color type = RGB
    ihdr.push(0); // compression
    ihdr.push(0); // filter
    ihdr.push(0); // interlace

    // Raw scanlines: 1 filter byte (0) + width * 3 RGB bytes per row
    let row_bytes = 1 + (width as usize) * 3;
    let mut single_row = Vec::with_capacity(row_bytes);
    single_row.push(0); // filter: None
    for _ in 0..width {
        single_row.extend_from_slice(&[0x38, 0xBD, 0xF8]); // sky-400
    }
    let mut raw = Vec::with_capacity(row_bytes * (height as usize));
    for _ in 0..height {
        raw.extend_from_slice(&single_row);
    }

    // Wrap raw scanlines in a valid stored-block zlib stream (RFC 1950 + RFC 1951)
    assert!(raw.len() <= u16::MAX as usize);
    let len = raw.len() as u16;
    let nlen = !len;
    let mut zlib = Vec::with_capacity(raw.len() + 11);
    zlib.push(0x78); // CMF: deflate, 32K window
    zlib.push(0x01); // FLG: no dict, check bits valid (0x7801 % 31 == 0)
    zlib.push(0x01); // BFINAL=1, BTYPE=00 (stored)
    zlib.extend_from_slice(&len.to_le_bytes());
    zlib.extend_from_slice(&nlen.to_le_bytes());
    zlib.extend_from_slice(&raw);

    // Adler-32 checksum
    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for &b in &raw {
        s1 = (s1 + u32::from(b)) % 65_521;
        s2 = (s2 + s1) % 65_521;
    }
    let adler = (s2 << 16) | s1;
    zlib.extend_from_slice(&adler.to_be_bytes());

    let mut png = Vec::new();
    png.extend_from_slice(&[0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1A, b'\n']);
    png.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    png.extend_from_slice(&png_chunk(b"IDAT", &zlib));
    png.extend_from_slice(&png_chunk(b"IEND", &[]));
    png
}

/// Builds a minimal syntactically valid baseline JPEG with SOF0 dimensions (1600x900, 3 channels).
fn make_minimal_jpeg(width: u16, height: u16) -> Vec<u8> {
    let mut jpg = Vec::new();
    jpg.extend_from_slice(&[0xFF, 0xD8]); // SOI
                                          // SOF0 marker (0xFF 0xC0), length = 17 (8-bit, 3 components)
    jpg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
    jpg.extend_from_slice(&height.to_be_bytes());
    jpg.extend_from_slice(&width.to_be_bytes());
    jpg.push(3); // 3 components (YCbCr / RGB)
    jpg.extend_from_slice(&[1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
    // SOS + minimal scan + EOI
    jpg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
    jpg.extend_from_slice(&[0x00, 0xFF, 0xD9]);
    jpg
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0F) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[test]
fn writes_validated_png_bytes_and_rejects_corrupt_payloads() {
    let png = make_minimal_rgb_png(16, 9);
    let pid = std::process::id();
    let path = std::env::temp_dir().join(format!("soql-bi-page-snapshot-{pid}.png"));

    // Pass-through via data URL Base64
    let data_url = format!("data:image/png;base64,{}", encode_base64(&png));
    let res = write_page_png_base64(&data_url, &path).expect("write page png");
    assert_eq!(res.width, 16);
    assert_eq!(res.height, 9);
    assert_eq!(res.bytes_written, png.len());

    let disk_bytes = fs::read(&path).expect("read png");
    assert_eq!(disk_bytes, png);
    let _ = fs::remove_file(&path);

    // Invalid signature or truncated header-only PNG is rejected with CoreError::Export
    let err = write_page_png(b"not a png", &path);
    assert!(matches!(err, Err(CoreError::Export(_))));
    let truncated_png = &png[..33];
    assert!(matches!(
        write_page_png(truncated_png, &path),
        Err(CoreError::Export(_))
    ));
}

#[test]
fn generates_valid_single_page_landscape_pdf_from_jpeg_and_rgb_png() {
    let pid = std::process::id();

    // 1. High-DPI JPEG payload -> /DCTDecode landscape PDF
    let jpeg = make_minimal_jpeg(2880, 1620);
    let jpeg_b64 = format!("data:image/jpeg;base64,{}", encode_base64(&jpeg));
    let pdf_path = std::env::temp_dir().join(format!("soql-bi-page-snapshot-{pid}.pdf"));
    let res = write_page_pdf_base64(&jpeg_b64, "Pipeline (Q1) — Overview", &pdf_path)
        .expect("write landscape pdf");
    assert_eq!(res.width, 2880);
    assert_eq!(res.height, 1620);
    assert!(res.bytes_written > jpeg.len());

    let pdf_bytes = fs::read(&pdf_path).expect("read pdf");
    let pdf_text = String::from_utf8_lossy(&pdf_bytes);
    assert!(pdf_bytes.starts_with(b"%PDF-1.4\n"));
    assert!(
        pdf_text.contains(&format!(
            "/MediaBox [0 0 {:.0} {:.0}]",
            LANDSCAPE_PDF_WIDTH_PT, LANDSCAPE_PDF_HEIGHT_PT
        )),
        "expected US Letter Landscape MediaBox"
    );
    assert!(pdf_text.contains("/Count 1"));
    assert!(pdf_text.contains("/Subtype /Image /Width 2880 /Height 1620"));
    assert!(pdf_text.contains("/Filter /DCTDecode"));
    // Non-ASCII em-dash title is UTF-16BE hex-encoded (<FEFF...>) without '?' mangling
    assert!(
        pdf_text.contains("/Title <FEFF"),
        "expected UTF-16BE hex title for em-dash title"
    );
    assert!(
        pdf_bytes
            .windows(jpeg.len())
            .any(|window| window == jpeg.as_slice()),
        "expected raw JPEG image stream bytes to be embedded verbatim inside PDF"
    );
    assert!(pdf_text.contains("\nxref\n0 7\n"));
    assert!(pdf_text.contains("\ntrailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n"));
    assert!(pdf_text.ends_with("%%EOF\n"));

    // Verify startxref offset points directly at "xref\n"
    let startxref_pos =
        pdf_text.rfind("startxref\n").expect("startxref marker") + "startxref\n".len();
    let xref_offset_str = pdf_text[startxref_pos..]
        .lines()
        .next()
        .expect("xref offset line");
    let xref_offset: usize = xref_offset_str.parse().expect("valid numeric xref offset");
    assert_eq!(&pdf_bytes[xref_offset..xref_offset + 5], b"xref\n");
    let _ = fs::remove_file(&pdf_path);

    // Truncated JPEG missing EOI is rejected
    let truncated_jpeg = &jpeg[..jpeg.len() - 2];
    assert!(matches!(
        build_landscape_pdf_from_image(truncated_jpeg, "Truncated"),
        Err(CoreError::Export(_))
    ));

    // 2. Lossless RGB PNG payload -> /FlateDecode + /Predictor 15 landscape PDF with ASCII title
    let png = make_minimal_rgb_png(32, 18);
    let (png_pdf, w, h) =
        build_landscape_pdf_from_image(&png, "Sales (Q1)").expect("build pdf from rgb png");
    assert_eq!((w, h), (32, 18));
    let png_pdf_text = String::from_utf8_lossy(&png_pdf);
    assert!(png_pdf_text.contains("/Filter /FlateDecode"));
    assert!(png_pdf_text.contains("/Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 32"));
    assert!(png_pdf_text.contains("/Title (Sales \\(Q1\\))"));
    assert!(png_pdf_text.ends_with("%%EOF\n"));
}

#[test]
fn generates_valid_multi_page_landscape_pdf_for_full_report() {
    let pid = std::process::id();
    let pdf_path = std::env::temp_dir().join(format!("soql-bi-report-snapshot-{pid}.pdf"));

    // Empty page slice is rejected cleanly
    assert!(matches!(
        build_landscape_pdf_from_images(&[], "Empty"),
        Err(CoreError::Export(_))
    ));
    assert!(matches!(
        write_report_pdf_base64(&[], "Empty", &pdf_path),
        Err(CoreError::Export(_))
    ));

    // Mixed 3-page deck (2 JPEGs + 1 RGB PNG) with distinct dimensions
    let page1 = make_minimal_jpeg(2880, 1620);
    let page2 = make_minimal_rgb_png(64, 36);
    let page3 = make_minimal_jpeg(1440, 1080);

    let payloads = vec![
        format!("data:image/jpeg;base64,{}", encode_base64(&page1)),
        format!("data:image/png;base64,{}", encode_base64(&page2)),
        format!("data:image/jpeg;base64,{}", encode_base64(&page3)),
    ];

    let res = write_report_pdf_base64(&payloads, "Executive Q1 — Full Report", &pdf_path)
        .expect("write multi-page report pdf");
    assert_eq!(res.page_count, 3);
    assert!(res.bytes_written > page1.len() + page3.len());

    let pdf_bytes = fs::read(&pdf_path).expect("read multi-page pdf");
    let pdf_text = String::from_utf8_lossy(&pdf_bytes);
    assert!(pdf_bytes.starts_with(b"%PDF-1.4\n"));
    assert!(pdf_text.contains("/Kids [3 0 R 6 0 R 9 0 R] /Count 3"));
    assert!(pdf_text.contains("/Subtype /Image /Width 2880 /Height 1620"));
    assert!(pdf_text.contains("/Subtype /Image /Width 64 /Height 36"));
    assert!(pdf_text.contains("/Subtype /Image /Width 1440 /Height 1080"));
    assert!(pdf_text.contains("/Filter /DCTDecode"));
    assert!(pdf_text.contains("/Filter /FlateDecode"));
    assert!(pdf_text.contains("/Title <FEFF"));
    // 1 Catalog + 1 Pages + 3 * (Page + Image + Content) + 1 Info = 12 objects -> xref 0 13
    assert!(pdf_text.contains("\nxref\n0 13\n"));
    assert!(pdf_text.contains("\ntrailer\n<< /Size 13 /Root 1 0 R /Info 12 0 R >>\nstartxref\n"));
    assert!(pdf_text.ends_with("%%EOF\n"));

    // Verify startxref and every single object offset in the xref table
    let startxref_pos =
        pdf_text.rfind("startxref\n").expect("startxref marker") + "startxref\n".len();
    let xref_offset: usize = pdf_text[startxref_pos..]
        .lines()
        .next()
        .expect("xref offset line")
        .parse()
        .expect("numeric xref offset");
    assert_eq!(&pdf_bytes[xref_offset..xref_offset + 5], b"xref\n");

    let xref_section = std::str::from_utf8(&pdf_bytes[xref_offset..]).expect("ASCII xref section");
    let mut lines = xref_section.lines();
    assert_eq!(lines.next(), Some("xref"));
    assert_eq!(lines.next(), Some("0 13"));
    assert_eq!(lines.next(), Some("0000000000 65535 f "));
    for obj_id in 1..=12usize {
        let entry = lines.next().expect("xref object entry");
        let off: usize = entry[..10].parse().expect("object byte offset");
        let expected_header = format!("{obj_id} 0 obj\n");
        assert_eq!(
            &pdf_bytes[off..off + expected_header.len()],
            expected_header.as_bytes(),
            "xref offset mismatch for object {obj_id}"
        );
    }

    let _ = fs::remove_file(&pdf_path);
}
