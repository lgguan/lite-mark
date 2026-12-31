function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Expand lightweight date/time/title placeholders inside a local Markdown template. */
export function renderTemplateContent(
  raw: string,
  title: string,
  now: Date = new Date()
): string {
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const datetime = `${date} ${time}`;
  const cleanTitle = title.replace(/\.md$/i, "");

  return raw.replace(/\{\{\s*(date|time|datetime|title)\s*\}\}/gi, (_match, key: string) => {
    switch (key.toLowerCase()) {
      case "date":
        return date;
      case "time":
        return time;
      case "datetime":
        return datetime;
      case "title":
        return cleanTitle;
      default:
        return _match;
    }
  });
}
