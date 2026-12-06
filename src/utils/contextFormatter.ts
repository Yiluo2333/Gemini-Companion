import { ContextSnippet } from "../types";

export function formatSnippetSourceLabel(snippet: ContextSnippet): string {
  const proc = snippet.sourceProcess
    ? snippet.sourceProcess.replace(/\.exe$/i, "")
    : "";
  const title = (snippet.sourceTitle || "").trim();
  if (title && proc) {
    if (title.toLowerCase().includes(proc.toLowerCase())) {
      return title.length > 48 ? `${title.slice(0, 48)}…` : title;
    }
    const shortTitle = title.length > 38 ? `${title.slice(0, 38)}…` : title;
    return `${proc} · ${shortTitle}`;
  }
  if (title) {
    return title.length > 48 ? `${title.slice(0, 48)}…` : title;
  }
  if (proc) {
    return proc;
  }
  return "";
}

export function formatSnippetShortBadge(snippet: ContextSnippet): string {
  if (snippet.kind === "window") {
    const t = (snippet.sourceTitle || snippet.text || "当前窗口").trim();
    return t.length > 16 ? `${t.slice(0, 16)}…` : t;
  }
  const clean = snippet.text.replace(/\s+/g, " ").trim();
  return clean.length > 18 ? `${clean.slice(0, 18)}…` : clean;
}

export interface SelectionBoundaryTrivia {
  leading: string;
  core: string;
  trailing: string;
}

/**
 * Splits an untrimmed raw selection into exact leading whitespace/indent (including `\u3000`
 * Chinese full-width spaces), trimmed core content, and trailing whitespace/paragraph breaks
 * normalized to Windows `\r\n` so pasting back never deletes a trailing paragraph mark `¶`
 * or glues the following paragraph onto the end of the current one.
 */
export function extractSelectionBoundaryTrivia(
  rawSelection?: string | null
): SelectionBoundaryTrivia {
  if (!rawSelection) {
    return { leading: "", core: "", trailing: "" };
  }
  const norm = rawSelection
    .replace(/\r\n/g, "\n")
    .replace(/[\r\u000b\u2028\u2029]/g, "\n");
  if (!norm.trim()) {
    return { leading: "", core: "", trailing: "" };
  }

  const leadMatch = /^[\s\u3000]+/.exec(norm);
  const rawLead = leadMatch ? leadMatch[0] : "";
  const rest = norm.slice(rawLead.length);
  const trailMatch = /[\s\u3000]+$/.exec(rest);
  const rawTrail = trailMatch ? trailMatch[0] : "";
  const core = rawTrail ? rest.slice(0, rest.length - rawTrail.length) : rest;

  return {
    leading: rawLead.replace(/\n/g, "\r\n"),
    core,
    trailing: rawTrail.replace(/\n/g, "\r\n"),
  };
}

export function buildMarkedSurroundingContext(snippet: ContextSnippet): string {
  const { core } = extractSelectionBoundaryTrivia(snippet.text || "");
  if (!core) return "";

  const pre = snippet.prefixContext || "";
  const suf = snippet.suffixContext || "";
  if (pre.trim() || suf.trim()) {
    const rawTarget = snippet.text || core;
    return `${pre}【<选中焦点>${rawTarget}</选中焦点>】${suf}`.trim();
  }

  const surr = (snippet.surroundingContext || "").trim();
  if (surr && surr !== core) {
    const idx = surr.indexOf(core);
    if (idx !== -1) {
      const before = surr.slice(0, idx);
      const after = surr.slice(idx + core.length);
      return `${before}【<选中焦点>${core}</选中焦点>】${after}`;
    }
    return surr;
  }

  return "";
}

export function hasRichSurroundingContext(snippet: ContextSnippet): boolean {
  if (snippet.kind === "window") return true;
  return Boolean(buildMarkedSurroundingContext(snippet));
}

export interface PolishStylePreset {
  id: string;
  shortLabel: string;
  fullLabel: string;
  emoji: string;
  title: string;
  polishInstruction: string;
  replaceInstruction: string;
}

export const POLISH_STYLE_PRESETS: PolishStylePreset[] = [
  {
    id: "standard",
    shortLabel: "流畅",
    fullLabel: "流畅润色",
    emoji: "✦",
    title: "纠正语病与生硬语序，自然顺畅且保持原意篇幅",
    polishInstruction:
      "在忠实保留原意与信息量的前提下，纠正语病与生硬衔接，使表达更流畅、地道、清晰，并简要说明修改点。",
    replaceInstruction:
      "在忠实保留原意与篇幅量级的前提下，纠正语病与生硬语序，优化字词衔接，使其流畅、地道、自然。",
  },
  {
    id: "concise",
    shortLabel: "精炼",
    fullLabel: "精炼简洁",
    emoji: "✂️",
    title: "删繁就简，去除冗余修饰与套话，保留核心信息",
    polishInstruction:
      "大幅精简冗余字词、重复表述与空洞套话，提炼核心信息，使行文紧凑干练、言简意赅，并简要说明删改点。",
    replaceInstruction:
      "删减冗余修饰、重复啰嗦与空洞套话，在完整保留核心事实与逻辑的前提下压缩篇幅，使表达紧凑干练、言简意赅。",
  },
  {
    id: "elaborate",
    shortLabel: "扩写",
    fullLabel: "扩写具体",
    emoji: "🔍",
    title: "结合语境丰富细节、补充逻辑层次，使单薄表述更充实",
    polishInstruction:
      "紧密结合上下文语境对内容进行合理扩写与细化，补充必要的逻辑过渡、具体阐述与层次感（切勿捏造违背语境的具体数值），使表达更加充实饱满。",
    replaceInstruction:
      "紧密结合上下文语境进行合理扩写与细化，补充必要的逻辑衔接、具体机制描述与表达层次（切勿凭空编造违背语境的实验数据），使原本简略的表述更充实、完整、有说服力。",
  },
  {
    id: "academic",
    shortLabel: "学术",
    fullLabel: "学术书面",
    emoji: "🎓",
    title: "严谨客观的论文、实验报告与技术文档书面语体",
    polishInstruction:
      "改写为严谨、客观、规范的学术论文/实验报告/技术文档书面语体，规范专业术语与因果逻辑表达，去除口语化词汇，并简要说明修改点。",
    replaceInstruction:
      "改写为严谨、客观、规范的学术论文与技术报告书面语体，提升专业术语准确度与句式严密性，消除口语化用词。",
  },
  {
    id: "professional",
    shortLabel: "商务",
    fullLabel: "得体商务",
    emoji: "💼",
    title: "礼貌周全、清晰稳重的职场沟通与汇报语体",
    polishInstruction:
      "改写为礼貌、得体、稳重且重点清晰的职场商务沟通/邮件汇报语体，兼顾专业度与沟通分寸感，并简要说明修改点。",
    replaceInstruction:
      "改写为礼貌、得体、稳重的职场商务沟通与正式汇报语体，使诉求清晰明确且富有分寸感。",
  },
  {
    id: "natural",
    shortLabel: "自然",
    fullLabel: "通俗自然",
    emoji: "💬",
    title: "去除生硬书面腔与翻译腔，平实自然易读",
    polishInstruction:
      "去除生硬的翻译腔、公文套话或晦涩长句，改写为平实自然、通俗易懂、贴近真人交流的顺畅表达，并简要说明修改点。",
    replaceInstruction:
      "去除生硬翻译腔、套话与拗口长句，改写为平实自然、通俗易读、贴近真人表达的顺畅语句。",
  },
];

export function parsePolishOrReplaceAction(action: string): {
  mode: "polish" | "replace" | null;
  preset: PolishStylePreset;
} {
  const raw = (action || "").trim();
  let mode: "polish" | "replace" | null = null;
  let styleId = "standard";

  if (raw === "polish" || raw.startsWith("polish:")) {
    mode = "polish";
    styleId = raw.includes(":") ? raw.split(":")[1] || "standard" : "standard";
  } else if (raw === "replace" || raw.startsWith("replace:")) {
    mode = "replace";
    styleId = raw.includes(":") ? raw.split(":")[1] || "standard" : "standard";
  }

  const preset =
    POLISH_STYLE_PRESETS.find((p) => p.id === styleId) ||
    POLISH_STYLE_PRESETS[0];
  return { mode, preset };
}

export function isAutoReplaceAction(action: string): boolean {
  return action === "replace" || action.startsWith("replace:");
}

export function isSelectionPresetAction(action: string): boolean {
  if (
    action === "translate" ||
    action === "explain" ||
    action === "summarize"
  ) {
    return true;
  }
  return parsePolishOrReplaceAction(action).mode !== null;
}

export function buildSelectionActionPrompt(
  action: string,
  snippet: ContextSnippet,
  enableContext = true
): { composedText: string; displayLabel: string } {
  const { core: target } = extractSelectionBoundaryTrivia(snippet.text);
  const srcLabel = formatSnippetSourceLabel(snippet);
  const markedCtx = enableContext ? buildMarkedSurroundingContext(snippet) : "";
  const srcLine = srcLabel ? `[来源窗口]: ${srcLabel}\n` : "";

  const parsedStyle = parsePolishOrReplaceAction(action);

  if (parsedStyle.mode === "replace") {
    const { preset } = parsedStyle;
    const ctxSection = markedCtx
      ? `${srcLine}[所在前后文语境（其中 <选中焦点> 为待原位替换的高亮部分）]:\n${markedCtx}\n\n`
      : srcLine
      ? `${srcLine}\n`
      : "";
    const multiParaRule = target.includes("\n")
      ? "若[待替换的目标文本]包含多个自然段换行，请严格保持相同的段落划分与段首缩进结构；"
      : "请保持单段输出，切勿自行拆段换行；";
    const styleBadge =
      preset.id === "standard" ? "原地润色替换" : `原地替换（${preset.fullLabel}）`;
    return {
      displayLabel: `⇄ ${styleBadge}：\n${target}`,
      composedText:
        `${ctxSection}[待替换的目标文本]:\n${target}\n\n` +
        `[改写风格要求（${preset.fullLabel}）]:\n` +
        `请结合上述前后文的语境、人称、语种与标点衔接，按以下方向改写[待替换的目标文本]：${preset.replaceInstruction}\n` +
        `严格输出要求：仅直接输出可用于原位替换 <选中焦点> 的最终纯文本结果；${multiParaRule}不要重复输出 <选中焦点> 之外的前后文或外围标点，不要包裹引号或 Markdown 代码块，也不要附带任何解释说明。`,
    };
  }

  if (parsedStyle.mode === "polish") {
    const { preset } = parsedStyle;
    const styleTitle =
      preset.id === "standard"
        ? "✨ 结合语境润色"
        : `${preset.emoji} 润色（${preset.fullLabel}）`;
    if (markedCtx) {
      return {
        displayLabel: `${styleTitle}：\n${target}`,
        composedText:
          `${srcLine}[所在前后文语境]:\n${markedCtx}\n\n` +
          `[当前选中待润色片段]:\n${target}\n\n` +
          `请结合[所在前后文语境]的整体文风与前后衔接，对[当前选中待润色片段]执行「${preset.fullLabel}」：${preset.polishInstruction}`,
      };
    }
    return {
      displayLabel: `${
        preset.id === "standard" ? "✨ 润色选中文本" : `${preset.emoji} ${preset.fullLabel}`
      }：\n${target}`,
      composedText:
        `请对以下文本执行「${preset.fullLabel}」（${preset.polishInstruction}）：\n\n` +
        target,
    };
  }

  if (action === "translate") {
    if (markedCtx) {
      return {
        displayLabel: `🌐 结合语境翻译：\n${target}`,
        composedText:
          `${srcLine}[所在前后文语境（仅供确定词义与语体，请勿整段全译）]:\n${markedCtx}\n\n` +
          `[当前选中待翻译文本]:\n${target}\n\n` +
          "请结合[所在前后文语境]中的准确词义与专业语境，仅将[当前选中待翻译文本]精准自然地翻译（若为中文则译为地道英文，若为外文则译为流畅中文，保留原有格式）。",
      };
    }
    return {
      displayLabel: `🌐 翻译选中文本：\n${target}`,
      composedText:
        "请将以下内容精准自然地翻译（若为中文则译为地道英文，若为外文则译为流畅中文，保留专业术语与原有格式）：\n\n" +
        target,
    };
  }

  if (action === "explain") {
    if (markedCtx) {
      return {
        displayLabel: `💡 结合语境解释：\n${target}`,
        composedText:
          `${srcLine}[所在前后文语境（其中 <选中焦点> 为用户提问的具体位置）]:\n${markedCtx}\n\n` +
          `[当前选中焦点]:\n${target}\n\n` +
          "请紧密结合[所在前后文语境]，通俗清晰地解释[当前选中焦点]在此语境下的准确含义、背景知识与关键细节（切勿脱离上下文按孤立字面歧义硬解）。",
      };
    }
    return {
      displayLabel: `💡 解释选中内容：\n${target}`,
      composedText:
        "请通俗清晰地解释以下内容的核心含义、背景知识与关键细节：\n\n" + target,
    };
  }

  // Default: summarize
  if (markedCtx && target.length < 80) {
    return {
      displayLabel: `📝 总结选中内容：\n${target}`,
      composedText:
        `${srcLine}[所在前后文语境]:\n${markedCtx}\n\n` +
        `[当前选中焦点]:\n${target}\n\n` +
        "请结合上下文提炼上述内容的核心结论，给出结构化简明要点总结。",
    };
  }
  return {
    displayLabel: `📝 总结选中内容：\n${target}`,
    composedText: "请提炼以下内容的核心结论，给出结构化简明要点总结：\n\n" + target,
  };
}

export function buildContextSnippetsPromptBlock(
  snippets: ContextSnippet[],
  enableContext = true
): string {
  if (!snippets || snippets.length === 0) return "";

  if (snippets.length === 1) {
    const s = snippets[0];
    const srcLabel = formatSnippetSourceLabel(s);
    if (s.kind === "window") {
      return (
        `【当前活动窗口上下文${srcLabel ? ` · ${srcLabel}` : ""}】\n` +
        `${(s.surroundingContext || s.text || "").trim()}`
      );
    }
    const marked = enableContext ? buildMarkedSurroundingContext(s) : "";
    if (marked) {
      return (
        `${srcLabel ? `【引用来源窗口】${srcLabel}\n` : ""}` +
        `【所在前后文语境（其中 <选中焦点> 为用户精准选中的目标位置）】\n${marked}\n` +
        `【当前选中焦点】\n${s.text.trim()}\n` +
        `（请务必结合【所在前后文语境】来理解并解答关于【当前选中焦点】的提问）`
      );
    }
    const quotedLines = s.text
      .trim()
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    return `以下是引用的上下文片段${srcLabel ? `（来自：${srcLabel}）` : ""}：\n${quotedLines}`;
  }

  // Multi-snippet collector (#1, #2, ...)
  const blocks = snippets.map((s, idx) => {
    const num = idx + 1;
    const srcLabel = formatSnippetSourceLabel(s);
    if (s.kind === "window") {
      return (
        `【片段 #${num} · 窗口上下文${srcLabel ? `（${srcLabel}）` : ""}】\n` +
        `${(s.surroundingContext || s.text || "").trim()}`
      );
    }
    const marked = enableContext ? buildMarkedSurroundingContext(s) : "";
    if (marked) {
      return (
        `【片段 #${num}${srcLabel ? ` · 来源：${srcLabel}` : ""}】\n` +
        `- 所在前后文语境：${marked}\n` +
        `- 选中焦点：${s.text.trim()}`
      );
    }
    return (
      `【片段 #${num}${srcLabel ? ` · 来源：${srcLabel}` : ""}】\n` +
      `- 选中内容：${s.text.trim()}`
    );
  });

  return (
    `以下是按顺序收集的 ${snippets.length} 段上下文资料（每段均保留各自的出处与前后文语境，请结合各自语境综合分析）：\n\n` +
    blocks.join("\n\n")
  );
}

export function buildDisplayQuoteFromSnippets(snippets: ContextSnippet[]): string | undefined {
  if (!snippets || snippets.length === 0) return undefined;
  if (snippets.length === 1) {
    const s = snippets[0];
    if (s.kind === "window") {
      return `[窗口语境] ${s.sourceTitle || "当前窗口"}`;
    }
    return s.text.trim() || undefined;
  }
  return snippets
    .map((s, i) =>
      s.kind === "window"
        ? `[#${i + 1} 窗口] ${s.sourceTitle || "当前窗口"}`
        : `[#${i + 1}] ${s.text.replace(/\s+/g, " ").trim()}`
    )
    .join("\n");
}

export function cleanTextForInPlacePaste(
  rawMarkdown: string,
  originalRawSelection?: string | null
): string {
  let s = (rawMarkdown || "").replace(/^[\s\u3000]+|[\s\u3000]+$/g, "");
  if (!s) return "";

  // Strip single outer fenced code block if model wrapped a one-shot rewrite in ```
  const fenceMatch = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(s);
  if (fenceMatch) {
    s = fenceMatch[1].replace(/^[\s\u3000]+|[\s\u3000]+$/g, "");
  }

  // Strip single inline backticks for short single-line text
  if (!s.includes("\n") && s.length >= 2 && s.startsWith("`") && s.endsWith("`")) {
    s = s.slice(1, -1);
  }

  if (!originalRawSelection) {
    return s.replace(/\r?\n/g, "\r\n");
  }

  const { leading, core, trailing } = extractSelectionBoundaryTrivia(
    originalRawSelection
  );

  // If original core selection was a single paragraph without internal line breaks,
  // prevent accidental model line-wrapping inside the paragraph while preserving trailing `\r\n`
  if (core && !core.includes("\n") && s.includes("\n")) {
    s = s.replace(/\s*\r?\n\s*/g, " ");
  } else {
    s = s.replace(/\r?\n/g, "\r\n");
  }

  return `${leading}${s}${trailing}`;
}

export function summarizeMarkdownPreview(rawMarkdown: string, maxChars = 84): string {
  const plain = (rawMarkdown || "")
    .replace(/```[\s\S]*?```/g, " [代码块] ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " [图片] ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~]+/g, " ")
    .replace(/\$\$[\s\S]*?\$\$/g, " [公式] ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "已完成生成，点击展开查看详情";
  return plain.length > maxChars ? `${plain.slice(0, maxChars)}…` : plain;
}
