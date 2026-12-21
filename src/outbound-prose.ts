// Apply before preview and approval. Never rewrite approved transport bytes.
export function formatOutboundProse(text: string): string {
  return text
    .replace(/^(?:Andrea:\s*){2,}/i, 'Andrea: ')
    .replace(
      /^(?:Andrea:\s*)+(?=(?:I'm Andrea|I’m Andrea|This is Andrea|Andrea here)\b)/i,
      '',
    )
    .replace(
      /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|https?:\/\/\S+|[ \t]*[—–][ \t]*/gi,
      (part) => (/^[ \t]*[—–]/.test(part) ? ', ' : part),
    );
}
