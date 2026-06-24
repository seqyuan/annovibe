import { encodeFilePathForApi } from "@/lib/file-paths";
import type { ImageContent } from "@/lib/types";

export interface UploadedChatImage {
  path: string;
  mimeType: string;
  name: string;
  size: number;
  previewUrl?: string;
}

export function fileReadUrlForPath(filePath: string): string {
  return `/api/files/${encodeFilePathForApi(filePath)}?type=read`;
}

export async function uploadChatImages(
  cwd: string,
  images: Array<{ data: string; mimeType: string; name?: string; previewUrl?: string }>,
): Promise<UploadedChatImage[]> {
  if (!images.length) return [];
  const res = await fetch("/api/images/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      cwd,
      images: images.map((img) => ({
        data: img.data,
        mimeType: img.mimeType,
        name: img.name,
      })),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    uploaded?: UploadedChatImage[];
    error?: string;
  };
  if (!res.ok || body.error) {
    throw new Error(body.error ?? `Upload failed (HTTP ${res.status})`);
  }
  const uploaded = body.uploaded ?? [];
  return uploaded.map((item, index) => ({
    ...item,
    previewUrl: images[index]?.previewUrl,
  }));
}

export function imageContentFromUpload(image: UploadedChatImage): ImageContent {
  return {
    type: "image",
    path: image.path,
    mimeType: image.mimeType,
    name: image.name,
    source: {
      type: "url",
      url: fileReadUrlForPath(image.path),
      media_type: image.mimeType,
    },
  };
}
