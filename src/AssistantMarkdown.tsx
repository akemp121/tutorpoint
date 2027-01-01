import { invoke } from "@tauri-apps/api/core";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Root, RootContent, Text, PhrasingContent } from "mdast";
import { safeCitationUrl } from "./aiConversation";
import type { AiCitation } from "./projectStore";
import "./AssistantMarkdown.css";

/** Citation offsets count Unicode code points; Markdown positions count UTF-16 units. */
function citationsPlugin(text: string, citations: AiCitation[]) {
  return () => (tree: Root) => {
    const offsets = [0];
    for (const char of text) offsets.push(offsets[offsets.length - 1] + char.length);
    const sources = citations.map((citation, index) => ({ citation, index, url: safeCitationUrl(citation.url), placed: false }));
    function link(source: typeof sources[number]): PhrasingContent {
      return { type: "link", url: source.url!, title: source.citation.title, data: { hProperties: { ariaLabel: source.citation.title } }, children: [{ type: "text", value: `[${source.index + 1}]` }] };
    }
    function walk(node: Root | RootContent | PhrasingContent, blocked = false) {
      if (!("children" in node)) return;
      const unsafe = blocked || node.type === "link" || node.type === "linkReference";
      const children = node.children as (RootContent | PhrasingContent)[];
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!unsafe && child.type === "text" && child.position?.start.offset !== undefined && child.position.end.offset !== undefined) {
          const start = child.position.start.offset;
          const end = child.position.end.offset;
          // Escapes and entities do not have a one-to-one mapping to source positions.
          if (text.slice(start, end) === child.value) {
            const matches = sources.filter(({ citation, url, placed }) => {
              const a = citation.startIndex, b = citation.endIndex;
              return !placed && !!url && Number.isSafeInteger(a) && Number.isSafeInteger(b) && a! >= 0 && b! > a! && b! < offsets.length && offsets[a!] >= start && offsets[b!] <= end;
            }).sort((a, b) => a.citation.endIndex! - b.citation.endIndex! || a.index - b.index);
            if (matches.length) {
              const replacement: PhrasingContent[] = [];
              let cursor = 0;
              for (const source of matches) {
                const at = offsets[source.citation.endIndex!] - start;
                if (at > cursor) replacement.push({ type: "text", value: child.value.slice(cursor, at) } as Text);
                replacement.push(link(source));
                source.placed = true;
                cursor = at;
              }
              if (cursor < child.value.length) replacement.push({ type: "text", value: child.value.slice(cursor) });
              children.splice(i, 1, ...replacement);
              i += replacement.length - 1;
              continue;
            }
          }
        }
        walk(child, unsafe);
      }
    }
    walk(tree);
    const unplaced = sources.filter(source => source.url && !source.placed);
    if (unplaced.length) {
      tree.children.push({ type: "paragraph", children: [
        { type: "text", value: "Sources: " },
        ...unplaced.flatMap((source, index): PhrasingContent[] => index ? [{ type: "text", value: " " }, link(source)] : [link(source)]),
      ] });
    }
  };
}

export function AssistantMarkdown({ text, citations = [] }: { text: string; citations?: AiCitation[] }) {
  return <div className="assistant-markdown"><ReactMarkdown
    remarkPlugins={[remarkGfm, citationsPlugin(text, citations)]}
    skipHtml
    urlTransform={url => safeCitationUrl(url) ?? ""}
    components={{
      img: () => null,
      a: ({ href, children, title, "aria-label": ariaLabel }) => href ? <a href={href} title={title} aria-label={ariaLabel} onClick={event => {
        event.preventDefault();
        void invoke("open_citation", { url: href }).catch(() => {});
      }}>{children}</a> : <>{children}</>,
      pre: ({ children }) => <pre tabIndex={0} aria-label="Code block">{children}</pre>,
      table: ({ children }) => <div className="assistant-markdown-table" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div>,
    }}
  >{text}</ReactMarkdown></div>;
}
