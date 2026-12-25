/** Breaks text at spaces so no line is wider than `width`; a longer word is cut. */
export function wrapText(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (let word of paragraph.split(" ")) {
      const joined = line ? `${line} ${word}` : word;
      if (measure(joined) <= width) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      while (word.length > 1 && measure(word) > width) {
        let fits = 1;
        while (fits < word.length - 1 && measure(word.slice(0, fits + 1)) <= width) fits++;
        lines.push(word.slice(0, fits));
        word = word.slice(fits);
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
}
