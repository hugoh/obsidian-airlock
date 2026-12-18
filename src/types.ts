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

/** What is installed for a plugin or a theme, and how its manifest names it. */
export interface Kind {
  files: string[];
  /** The file with the code; its attestation is the one that matters. */
  primary: string;
  key: "id" | "name";
}

export const PLUGIN: Kind = {
  files: INSTALLED_FILES,
  primary: "main.js",
  key: "id",
};

export const THEME: Kind = {
  files: ["manifest.json", "theme.css"],
  primary: "theme.css",
  key: "name",
};
