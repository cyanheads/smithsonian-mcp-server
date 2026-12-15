/**
 * @fileoverview Media flags shared by search, browse and related object rows.
 * @module mcp-server/tools/discovery-media
 */

import { z } from '@cyanheads/mcp-ts-core';

/** The metadata license and the availability of image entries are independent. */
export const discoveryMedia = {
  is_cc0: z
    .boolean()
    .describe('True when the object metadata is CC0. Check has_cc0_images for images.'),
  has_cc0_images: z
    .boolean()
    .describe(
      'True when the catalog record behind this row has at least one CC0 image eligible for smithsonian_get_media in default images mode. That call can read a different snapshot. Available resolutions vary.',
    ),
};
