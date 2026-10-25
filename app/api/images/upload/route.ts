import { existsSync } from "fs";
import { NextResponse } from "next/server";
import { saveBase64Images } from "@/lib/image-uploads";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { apiErrorResponse } from "@/lib/api-error";

const MAX_IMAGES = 20;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_BATCH_BYTES = 40 * 1024 * 1024;

// POST /api/images/upload  body: { cwd, images: [{ data, mimeType, name? }] }
export async function POST(req: Request) {
  try {
    const body = await req.json() as {
      cwd?: string;
      images?: Array<{ data?: string; mimeType?: string; name?: string }>;
    };
    const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
    if (!cwd || !existsSync(cwd)) {
      return NextResponse.json({ error: "Valid cwd is required" }, { status: 400 });
    }

    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const images = Array.isArray(body.images) ? body.images : [];
    if (!images.length) {
      return NextResponse.json({ error: "No images provided" }, { status: 400 });
    }
    if (images.length > MAX_IMAGES) {
      return NextResponse.json({ error: `Too many images (max ${MAX_IMAGES})` }, { status: 413 });
    }

    let totalBytes = 0;
    const normalized = images.map((img, index) => {
      const data = typeof img.data === "string" ? img.data.trim() : "";
      const mimeType = typeof img.mimeType === "string" && img.mimeType.startsWith("image/")
        ? img.mimeType
        : "image/png";
      if (!data) throw new Error(`Image ${index + 1} is empty`);
      const bytes = Buffer.byteLength(data, "base64");
      if (bytes > MAX_IMAGE_BYTES) {
        throw new Error(`Image ${index + 1} exceeds ${MAX_IMAGE_BYTES / 1024 / 1024}MB`);
      }
      totalBytes += bytes;
      return {
        data,
        mimeType,
        name: typeof img.name === "string" ? img.name : undefined,
      };
    });

    if (totalBytes > MAX_BATCH_BYTES) {
      return NextResponse.json({ error: "Upload batch too large" }, { status: 413 });
    }

    const uploaded = saveBase64Images(cwd, normalized);
    return NextResponse.json({ success: true, uploaded });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/images/upload", status: 400 });
  }
}
