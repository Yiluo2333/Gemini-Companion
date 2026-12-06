import { invoke } from "@tauri-apps/api/core";
import { ChatSession } from "../types";

let activeDialogCount = 0;

export function isNativeFileDialogOpen(): boolean {
  return activeDialogCount > 0;
}

export async function withNativeDialogGuard<T>(fn: () => Promise<T>): Promise<T> {
  activeDialogCount += 1;
  try {
    return await fn();
  } finally {
    setTimeout(() => {
      activeDialogCount = Math.max(0, activeDialogCount - 1);
    }, 180);
  }
}

export function sanitizeFilename(raw: string, fallback = "gemini-export"): string {
  const cleaned = (raw || "")
    .replace(/[\\/:*?"<>|\r\n]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
  return cleaned || fallback;
}

export async function saveTextWithDialog(
  defaultFilename: string,
  content: string
): Promise<boolean> {
  try {
    const savedPath = await withNativeDialogGuard(() =>
      invoke<string | null>("save_text_file", {
        defaultFilename,
        content,
      })
    );
    return Boolean(savedPath);
  } catch (err) {
    console.error("save_text_file failed:", err);
    return false;
  }
}

export async function saveImageWithDialog(imageDataUrl: string): Promise<boolean> {
  try {
    const savedPath = await withNativeDialogGuard(() =>
      invoke<string | null>("save_image_data_url", {
        imageDataUrl,
      })
    );
    return Boolean(savedPath);
  } catch (err) {
    console.error("save_image_data_url failed:", err);
    return false;
  }
}

function buildDynamicFence(content: string): string {
  const runs = content.match(/`+/g);
  let maxBackticks = 2;
  if (runs) {
    for (const r of runs) {
      if (r.length > maxBackticks) {
        maxBackticks = r.length;
      }
    }
  }
  return "`".repeat(Math.max(3, maxBackticks + 1));
}

export function formatSessionAsMarkdown(session: ChatSession): string {
  const lines: string[] = [
    `# ${session.title || "Gemini Companion 会话归档"}`,
    ``,
    `- 导出时间：${new Date().toLocaleString("zh-CN")}`,
    `- 模型：${session.model || "Gemini Web"}`,
  ];

  if (session.notebookTitle) {
    lines.push(`- Notebook：${session.notebookTitle}`);
  }
  if (session.gemTitle) {
    lines.push(`- Gem 角色：${session.gemTitle}`);
  }
  if (session.webUrl) {
    lines.push(`- 会话链接：${session.webUrl}`);
  }

  lines.push(``, `---`, ``);

  for (const msg of session.messages) {
    const timeStr = new Date(msg.createdAt).toLocaleTimeString("zh-CN");
    if (msg.role === "user") {
      lines.push(`### 🧑 提问 (${timeStr})`);
      if (msg.quotedText && msg.quotedText.trim()) {
        const quotedLines = msg.quotedText
          .trim()
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n");
        lines.push(quotedLines, ``);
      }
      if (msg.images && msg.images.length > 0) {
        lines.push(`> 附带截图：${msg.images.length} 张`, ``);
      }
      if (msg.files && msg.files.length > 0) {
        const names = msg.files.map((f) => `\`${f.name}\``).join("、");
        lines.push(`> 附带文件：${names}`, ``);
      }
      lines.push(msg.content || "*(仅附件输入)*", ``);
    } else {
      const modelSuffix = msg.model ? ` · ${msg.model}` : "";
      lines.push(`### ✨ Gemini 回复 (${timeStr}${modelSuffix})`);
      if (msg.thinking) {
        lines.push(
          `<details><summary>思考推导过程</summary>\n\n${msg.thinking}\n\n</details>\n`
        );
      }
      if (msg.content) {
        lines.push(msg.content, ``);
      }
      if (msg.generatedImages && msg.generatedImages.length > 0) {
        lines.push(`> 生成图片：${msg.generatedImages.length} 张`, ``);
      }
      if (msg.canvas && msg.canvas.content) {
        const lang = msg.canvas.language || "";
        const fence = buildDynamicFence(msg.canvas.content);
        lines.push(
          `#### 📄 Canvas: ${msg.canvas.title || "画布内容"}`,
          ``,
          `${fence}${lang}`,
          msg.canvas.content,
          fence,
          ``
        );
      }
      if (msg.citations && msg.citations.length > 0) {
        lines.push(`#### 🔗 参考来源`, ``);
        msg.citations.forEach((cit, idx) => {
          const num = cit.index ?? idx + 1;
          if (cit.url) {
            lines.push(`- [${num}] [${cit.title}](${cit.url})`);
          } else {
            lines.push(`- [${num}] ${cit.title}`);
          }
        });
        lines.push(``);
      }
    }
    lines.push(`---`, ``);
  }

  return lines.join("\n");
}

export async function exportSessionToMarkdown(session: ChatSession): Promise<boolean> {
  if (!session || session.messages.length === 0) return false;
  const md = formatSessionAsMarkdown(session);
  const safeBase = sanitizeFilename(session.title, "gemini-session");
  const filename = safeBase.toLowerCase().endsWith(".md") ? safeBase : `${safeBase}.md`;
  return saveTextWithDialog(filename, md);
}
