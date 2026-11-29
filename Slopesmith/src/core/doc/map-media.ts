export const DEFAULT_MAP_VERSION = '1.0.0';
export const MAP_IMAGE_MAX_EDGE = 1600;

export interface MapReleaseMetadata {
  projectId?: string;
  version?: string;
  exportDate?: string;
  titleImage?: string;
  screenshots?: string[];
}

export function isMapImage(ref: unknown): ref is string {
  return typeof ref === 'string' && /^Custom\/[A-Za-z0-9_-]+\.png$/.test(ref);
}

export function mapImageRefs(doc: { titleImage?: string; screenshots?: string[] }): string[] {
  return [doc.titleImage, ...(Array.isArray(doc.screenshots) ? doc.screenshots : [])].filter(isMapImage);
}
