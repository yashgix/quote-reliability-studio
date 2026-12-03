import { Check, TriangleAlert } from "lucide-react";
import type { Annotation } from "../../api";
import { Annotations } from "./Annotations";
import styles from "./Evaluate.module.css";

export interface Fact {
  label: string;
  value: string;
  /** A safety number that is not zero: shown in the warning colour with an icon. */
  alert?: boolean;
}

export interface ConclusionItem {
  title: string;
  lead: string;
  /** The lead itself is a safety number that is not zero. */
  leadAlert?: boolean;
  rule?: { met: boolean; text: string; criterion?: string; observed?: string };
  facts: Fact[];
  /** One line when this number needs reconciling with another view. */
  note?: string;
  /** Provenance for this item alone, when items come from different runs. */
  context?: string;
  /** Notes added to that run afterwards, shown under its provenance. */
  annotations?: Annotation[];
}

interface Props {
  items: ConclusionItem[];
  /** The run behind every number here, shown beside each headline. */
  context?: string;
}

/** What an eval concluded, before its tables: the choice, whether the rule held, and the safety numbers. */
export function Conclusion({ items, context }: Props) {
  return (
    <div className={styles.conclusion}>
      {items.map((item) => (
        <section key={item.title} className={styles.conclusionItem}>
          <h3 className="meta">{item.title}</h3>
          <p className={`${styles.lead} ${item.leadAlert ? styles.alert : ""}`}>{item.lead}</p>
          {(item.context ?? context) && <p className="meta">{item.context ?? context}</p>}
          <Annotations annotations={item.annotations} />
          {item.rule && (
            <p className={item.rule.met ? styles.ruleMet : styles.ruleMissed}>
              {item.rule.met ? (
                <Check size={14} aria-hidden />
              ) : (
                <TriangleAlert size={14} aria-hidden />
              )}
              {item.rule.text}
            </p>
          )}
          {item.rule?.criterion && <p className={styles.criterion}>Rule: {item.rule.criterion}</p>}
          {item.rule?.observed && (
            <p className={styles.criterion}>Observed: {item.rule.observed}</p>
          )}
          <dl className={styles.facts}>
            {item.facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd className={fact.alert ? styles.alert : undefined}>
                  {fact.alert && <TriangleAlert size={13} aria-hidden />}
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
          {item.note && <p className={styles.conclusionNote}>{item.note}</p>}
        </section>
      ))}
    </div>
  );
}
