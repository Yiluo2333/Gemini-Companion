const ELEMENT_MAP: Record<string, string> = {
  hydrogen: "H",
  neon: "Ne",
  carbon: "C",
  argon: "Ar",
  potassium: "K",
};

export function formatModelShortName(raw?: string | null): string {
  if (!raw) return "";
  const s = raw.replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (/^auto$/i.test(s)) return "Auto";
  return s.replace(
    /\b(hydrogen|neon|carbon|argon|potassium)\b/gi,
    (m) => ELEMENT_MAP[m.toLowerCase()] || m
  );
}

export function isSameModel(a?: string | null, b?: string | null): boolean {
  const rawA = (a ?? "").trim().toLowerCase();
  const rawB = (b ?? "").trim().toLowerCase();
  if (!rawA || !rawB) return false;
  if (rawA === rawB) return true;
  const shortA = formatModelShortName(a).toLowerCase();
  const shortB = formatModelShortName(b).toLowerCase();
  if (shortA === shortB) return true;
  if (shortA.endsWith(` ${shortB}`) || shortB.endsWith(` ${shortA}`)) return true;
  return false;
}
