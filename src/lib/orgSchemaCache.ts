import {
  describeOrgSObject,
  listOrgSObjects,
  type SObjectSchema,
  type SObjectSummary,
} from "./ipc";
import type { SoqlSchemaProvider } from "./soqlCompletion";

/**
 * In-memory per-Org Connection schema cache with in-flight promise deduplication.
 */
export class OrgSchemaCache {
  private sobjectsCache = new Map<string, Promise<SObjectSummary[]>>();
  private describeCache = new Map<string, Promise<SObjectSchema | null>>();

  providerFor(orgConnectionId: string): SoqlSchemaProvider | null {
    if (!orgConnectionId) return null;
    return {
      getSObjects: () =>
        this.getOrLoad(
          this.sobjectsCache,
          orgConnectionId,
          () => listOrgSObjects(orgConnectionId),
          [],
        ),
      getSObjectSchema: (sobject) =>
        this.getOrLoad(
          this.describeCache,
          `${orgConnectionId}:${sobject.toLowerCase()}`,
          () => describeOrgSObject(orgConnectionId, sobject),
          null,
        ),
    };
  }

  clear(): void {
    this.sobjectsCache.clear();
    this.describeCache.clear();
  }

  private getOrLoad<T>(
    cache: Map<string, Promise<T>>,
    key: string,
    loader: () => Promise<T>,
    fallback: T,
  ): Promise<T> {
    let pending = cache.get(key);
    if (!pending) {
      pending = loader().catch(() => {
        cache.delete(key);
        return fallback;
      });
      cache.set(key, pending);
    }
    return pending;
  }
}
