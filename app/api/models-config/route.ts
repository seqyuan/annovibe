import { NextResponse } from "next/server";
import { readFileSync, existsSync, mkdirSync } from "fs";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { invalidateModelsCache } from "@/lib/models-cache";
import { join, dirname } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { apiErrorResponse } from "@/lib/api-error";
import { sanitizeModelsConfig } from "@/lib/models-config-sanitize";

export const dynamic = "force-dynamic";

function getModelsPath(): string {
  return join(getAgentDir(), "models.json");
}

function readModelsJson(): Record<string, unknown> {
  const path = getModelsPath();
  if (!existsSync(path)) return { providers: {} };
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return { providers: {} };
  }
}

/**
 * 归一化逻辑在 lib/models-config-sanitize.ts（可单测）：过滤空 id、补齐 cost 组。
 */
function writeModelsJson(data: Record<string, unknown>): void {
  const path = getModelsPath();
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify(sanitizeModelsConfig(data), null, 2));
}

export async function GET() {
  return NextResponse.json(readModelsJson());
}

export async function PUT(req: Request) {
  try {
    const body: unknown = await req.json();
    // 畸形 body（null / 数组 / 字符串 / 数字）必须在校验层就退回：
    // `sanitizeModelsConfig` 对它们会退成 `{ providers: {} }`，直接写盘等于
    // 一次错误请求就把用户的 models.json 清空。
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "models.json 必须是一个 JSON 对象" }, { status: 400 });
    }
    writeModelsJson(body as Record<string, unknown>);
    invalidateModelsCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/models-config" });
  }
}
