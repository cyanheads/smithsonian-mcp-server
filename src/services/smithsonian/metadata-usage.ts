/**
 * @fileoverview EDAN record licenses shared by the live reader and bulk writer.
 * @module services/smithsonian/metadata-usage
 */

import { isRecord } from '@cyanheads/mcp-ts-core/utils';

/** Archives records wrap metadata usage in an array. Only the first entry applies. */
export function metadataUsage(value: unknown) {
  const usage = Array.isArray(value) ? value[0] : value;
  return isRecord(usage) ? usage : undefined;
}
