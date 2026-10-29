import { NextResponse } from "next/server";
import { homedir } from "os";
import { join } from "path";
import {
  loadGlobalConfig,
  loadProjectConfig,
  saveGlobalConfig,
  saveProjectConfig,
  scanAllEnvironments,
  scanPythonEnvironments,
  scanREnvironments,
  type GlobalConfig,
  type KernelConfig,
  type KernelLanguage,
  type ProjectConfig,
} from "@seqyuan/kernel-lite-core";
import { apiErrorResponse } from "@/lib/api-error";
import { assertProjectWriteAllowed, ProjectAccessDeniedError } from "@/lib/file-access";

export const dynamic = "force-dynamic";

type KernelInput = Partial<KernelConfig> & {
  args?: unknown;
  env?: unknown;
};

const LANGUAGES = new Set<KernelLanguage>(["python", "r"]);

function isLanguage(value: unknown): value is KernelLanguage {
  return typeof value === "string" && LANGUAGES.has(value as KernelLanguage);
}

function globalConfigPath(): string {
  return join(homedir(), ".config", "warmplot.json");
}

function projectConfigPath(cwd: string): string {
  return join(cwd, ".pi", "warmplot.json");
}

function kernelFingerprint(kernel: KernelConfig): string {
  return JSON.stringify({
    language: kernel.language,
    command: kernel.command,
    args: kernel.args,
    env: kernel.env,
  });
}

function kernelIdBase(displayName: string): string {
  return displayName
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "kernel";
}

function uniqueKernelId(globalConfig: GlobalConfig, base: string): string {
  let id = base;
  let counter = 1;
  while (globalConfig.kernels[id]) {
    id = `${base}-${counter}`;
    counter += 1;
  }
  return id;
}

function normalizeKernel(input: KernelInput): KernelConfig {
  if (!isLanguage(input.language)) {
    throw new Error("Kernel language must be python or r");
  }
  if (typeof input.command !== "string" || !input.command.trim()) {
    throw new Error("Kernel command is required");
  }
  const args = Array.isArray(input.args)
    ? input.args.map((arg) => String(arg))
    : input.language === "python"
      ? ["-u"]
      : ["--slave", "--vanilla"];
  const env = input.env && typeof input.env === "object" && !Array.isArray(input.env)
    ? Object.fromEntries(Object.entries(input.env).map(([key, value]) => [key, String(value)]))
    : {};

  return {
    language: input.language,
    command: input.command.trim(),
    args,
    displayName: typeof input.displayName === "string" && input.displayName.trim()
      ? input.displayName.trim()
      : `${input.language} (${input.command.trim()})`,
    env,
  };
}

function serialize(globalConfig: GlobalConfig, projectConfig: ProjectConfig | null, cwd: string | null) {
  const projectSelected = (projectConfig?.selectedKernels ?? {}) as Partial<Record<KernelLanguage, string>>;
  const kernels = Object.entries(globalConfig.kernels).map(([id, config]) => {
    const effectiveId = projectSelected[config.language] ?? globalConfig.defaultKernel[config.language] ?? null;
    return {
      id,
      ...config,
      isDefault: globalConfig.defaultKernel[config.language] === id,
      isProjectSelected: projectSelected[config.language] === id,
      isEffective: effectiveId === id,
    };
  });

  return {
    kernels,
    defaultKernel: globalConfig.defaultKernel,
    selectedKernels: projectSelected,
    scanCache: globalConfig.scanCache,
    paths: {
      global: globalConfigPath(),
      project: cwd ? projectConfigPath(cwd) : null,
    },
  };
}

async function loadState(cwd: string | null) {
  const globalConfig = await loadGlobalConfig();
  const projectConfig = cwd ? await loadProjectConfig(cwd) : null;
  return { globalConfig, projectConfig };
}

function accessDenied(error: unknown): NextResponse | null {
  if (error instanceof ProjectAccessDeniedError) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  return null;
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const cwd = searchParams.get("cwd");
    if (cwd) await assertProjectWriteAllowed(cwd);
    const { globalConfig, projectConfig } = await loadState(cwd);
    return NextResponse.json(serialize(globalConfig, projectConfig, cwd));
  } catch (error) {
    const denied = accessDenied(error);
    if (denied) return denied;
    return apiErrorResponse(error, { context: "GET /api/plot-kernels" });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as {
      action?: string;
      cwd?: unknown;
      language?: unknown;
      kernelId?: unknown;
      kernel?: KernelInput;
    };
    const action = body.action;
    const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : null;
    if (cwd) {
      const writesProjectFile = action === "select" || action === "delete";
      await assertProjectWriteAllowed(cwd, writesProjectFile ? [projectConfigPath(cwd)] : []);
    }
    const { globalConfig, projectConfig } = await loadState(cwd);

    if (action === "scan") {
      const language = isLanguage(body.language) ? body.language : null;
      const result = language
        ? language === "python"
          ? await scanPythonEnvironments(cwd ?? undefined)
          : await scanREnvironments(cwd ?? undefined)
        : await scanAllEnvironments(cwd ?? undefined);
      const existing = new Set(Object.values(globalConfig.kernels).map(kernelFingerprint));
      const added: Array<{ id: string } & KernelConfig> = [];
      let skipped = 0;

      for (const kernel of result.newKernels) {
        const fingerprint = kernelFingerprint(kernel);
        if (existing.has(fingerprint)) {
          skipped += 1;
          continue;
        }
        const id = uniqueKernelId(globalConfig, kernelIdBase(kernel.displayName));
        globalConfig.kernels[id] = kernel;
        existing.add(fingerprint);
        added.push({ id, ...kernel });
      }
      globalConfig.scanCache = {
        lastScan: new Date().toISOString(),
        scannedKernels: Object.keys(globalConfig.kernels),
      };
      await saveGlobalConfig(globalConfig);
      const nextProject = cwd ? await loadProjectConfig(cwd) : null;
      return NextResponse.json({
        success: true,
        added,
        skipped,
        errors: result.errors,
        ...serialize(globalConfig, nextProject, cwd),
      });
    }

    if (action === "select") {
      if (!cwd) return NextResponse.json({ error: "cwd is required" }, { status: 400 });
      if (!isLanguage(body.language) || typeof body.kernelId !== "string") {
        return NextResponse.json({ error: "language and kernelId are required" }, { status: 400 });
      }
      const kernel = globalConfig.kernels[body.kernelId];
      if (!kernel || kernel.language !== body.language) {
        return NextResponse.json({ error: "Kernel not found for selected language" }, { status: 404 });
      }
      const nextProject: ProjectConfig = projectConfig ?? {
        version: "1.0",
        selectedKernels: {} as Record<KernelLanguage, string>,
      };
      nextProject.selectedKernels = {
        ...(nextProject.selectedKernels ?? {}),
        [body.language]: body.kernelId,
      } as Record<KernelLanguage, string>;
      await saveProjectConfig(cwd, nextProject);
      return NextResponse.json({ success: true, ...serialize(globalConfig, nextProject, cwd) });
    }

    if (action === "setDefault") {
      if (!isLanguage(body.language) || typeof body.kernelId !== "string") {
        return NextResponse.json({ error: "language and kernelId are required" }, { status: 400 });
      }
      const kernel = globalConfig.kernels[body.kernelId];
      if (!kernel || kernel.language !== body.language) {
        return NextResponse.json({ error: "Kernel not found for selected language" }, { status: 404 });
      }
      globalConfig.defaultKernel[body.language] = body.kernelId;
      await saveGlobalConfig(globalConfig);
      const nextProject = cwd ? await loadProjectConfig(cwd) : null;
      return NextResponse.json({ success: true, ...serialize(globalConfig, nextProject, cwd) });
    }

    if (action === "add") {
      if (typeof body.kernelId !== "string" || !body.kernelId.trim()) {
        return NextResponse.json({ error: "kernelId is required" }, { status: 400 });
      }
      const kernelId = body.kernelId.trim();
      if (globalConfig.kernels[kernelId]) {
        return NextResponse.json({ error: "Kernel ID already exists" }, { status: 409 });
      }
      globalConfig.kernels[kernelId] = normalizeKernel(body.kernel ?? {});
      await saveGlobalConfig(globalConfig);
      const nextProject = cwd ? await loadProjectConfig(cwd) : null;
      return NextResponse.json({ success: true, ...serialize(globalConfig, nextProject, cwd) });
    }

    if (action === "edit") {
      if (typeof body.kernelId !== "string" || !globalConfig.kernels[body.kernelId]) {
        return NextResponse.json({ error: "Kernel not found" }, { status: 404 });
      }
      globalConfig.kernels[body.kernelId] = normalizeKernel(body.kernel ?? {});
      await saveGlobalConfig(globalConfig);
      const nextProject = cwd ? await loadProjectConfig(cwd) : null;
      return NextResponse.json({ success: true, ...serialize(globalConfig, nextProject, cwd) });
    }

    if (action === "delete") {
      if (typeof body.kernelId !== "string" || !globalConfig.kernels[body.kernelId]) {
        return NextResponse.json({ error: "Kernel not found" }, { status: 404 });
      }
      if (body.kernelId === "default-python" || body.kernelId === "default-r") {
        return NextResponse.json({ error: "System default kernels cannot be deleted" }, { status: 400 });
      }
      delete globalConfig.kernels[body.kernelId];
      for (const language of ["python", "r"] as const) {
        if (globalConfig.defaultKernel[language] === body.kernelId) {
          delete (globalConfig.defaultKernel as Partial<Record<KernelLanguage, string>>)[language];
        }
      }
      await saveGlobalConfig(globalConfig);

      let nextProject = projectConfig;
      if (cwd && nextProject) {
        const selected = { ...(nextProject.selectedKernels ?? {}) } as Partial<Record<KernelLanguage, string>>;
        for (const language of ["python", "r"] as const) {
          if (selected[language] === body.kernelId) delete selected[language];
        }
        nextProject = { ...nextProject, selectedKernels: selected as Record<KernelLanguage, string> };
        await saveProjectConfig(cwd, nextProject);
      }
      return NextResponse.json({ success: true, ...serialize(globalConfig, nextProject, cwd) });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    const denied = accessDenied(error);
    if (denied) return denied;
    return apiErrorResponse(error, { context: "POST /api/plot-kernels", status: 500, expose: true });
  }
}
