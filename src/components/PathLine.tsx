import type { HopView } from "../types";
import type { Lang } from "../i18n";
import { t } from "../i18n";

export function PathLine({ hops, origin, here, lang }: { hops: HopView[]; origin: string | null; here: string; lang: Lang }) {
  if (hops.length === 0) {
    return (
      <div className="path">
        <span className="node here">{here}</span>
      </div>
    );
  }
  const forward = [...hops].reverse();
  const nodes = [forward[0].fromName || origin || t(lang, "unknownOrigin")];
  const edges = forward.map((hop) => hop.channel);
  for (const hop of forward) nodes.push(hop.toName);
  return (
    <div className="path" aria-label={nodes.join(" → ")}>
      {nodes.map((name, index) => (
        <span key={`${name}-${index}`} style={{ display: "contents" }}>
          {index > 0 && <span className="edge">{edges[index - 1]}</span>}
          <span className={index === nodes.length - 1 ? "node here" : "node"}>
            {name}
            {index === nodes.length - 1 ? ` · ${t(lang, "youAreHere")}` : ""}
          </span>
        </span>
      ))}
    </div>
  );
}
