export function sourceSelection(source, document) {
  if (!source || !Number.isInteger(source.startLine) || !Number.isInteger(source.endLine)) return null;
  if (source.startLine < 1 || source.endLine < source.startLine || source.endLine > document.lineCount) return null;

  const endLine = source.endLine - 1;
  return {
    startLine: source.startLine - 1,
    startCharacter: 0,
    endLine,
    endCharacter: document.lineAt(endLine).text.length,
  };
}
