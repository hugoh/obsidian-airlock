interface Asset {
  name: string;
  url: string;
  updatedAt: string | null;
  digest?: string;
  size?: number;
}

export interface Release {
  tag: string;
  draft: boolean;
  prerelease: boolean;
  publishedAt: string | null;
  notes: string;
  assets: Asset[];
}

export const INSTALLED_FILES = ["main.js", "manifest.json", "styles.css"];
