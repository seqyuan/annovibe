import fs from "fs";
import path from "path";
import { writeFileNoFollow } from "./safe-write.ts";

export const ANNOVIBE_UPLOADS_DIR = ".annovibe-uploads";

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/avif": "avif",
};

export interface SavedChatImage {
  path: string;
  mimeType: string;
  name: string;
  size: number;
}

export interface Base64ChatImageInput {
  data: string;
  mimeType: string;
  name?: string;
}

export function extensionForMime(mimeType: string): string {
  return MIME_TO_EXT[mimeType.toLowerCase()] ?? "bin";
}

export function sanitizeUploadFileName(name: string): string | null {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "");
  if (!base || base === "_") return null;
  return base;
}

function uploadsDirForCwd(cwd: string): string {
  return path.join(cwd, ANNOVIBE_UPLOADS_DIR);
}

function uploadCandidatePath(dirPath: string, fileName: string, index: number): string {
  if (index === 0) return path.join(dirPath, fileName);
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  return path.join(dirPath, `${stem}-${index}${ext}`);
}

function ensureUploadsDir(cwd: string): string {
  const dir = uploadsDirForCwd(cwd);
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink()) {
      const error = new Error("Refusing to use a symlinked upload directory") as NodeJS.ErrnoException;
      error.code = "ELOOP";
      throw error;
    }
    if (!st.isDirectory()) {
      const error = new Error("Upload directory is not a directory") as NodeJS.ErrnoException;
      error.code = "ENOTDIR";
      throw error;
    }
    return dir;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveBase64Images(cwd: string, files: Base64ChatImageInput[]): SavedChatImage[] {
  if (!files.length) return [];
  const dir = ensureUploadsDir(cwd);
  const saved: SavedChatImage[] = [];

  for (const file of files) {
    const buffer = Buffer.from(file.data, "base64");
    if (!buffer.length) continue;

    const ext = extensionForMime(file.mimeType || "image/png");
    const requested = sanitizeUploadFileName(file.name ?? `image.${ext}`) ?? `image.${ext}`;
    const hasExt = path.extname(requested);
    const fileName = hasExt ? requested : `${requested}.${ext}`;

    let written: string | null = null;
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const target = uploadCandidatePath(dir, fileName, attempt);
      try {
        writeFileNoFollow(target, buffer, { exclusive: true });
        written = target;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
    }
    if (!written) throw new Error(`Could not allocate upload path for ${fileName}`);

    saved.push({
      path: written,
      mimeType: file.mimeType || "image/png",
      name: path.basename(written),
      size: buffer.length,
    });
  }

  return saved;
}
