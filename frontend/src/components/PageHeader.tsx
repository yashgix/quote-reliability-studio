import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import styles from "./PageHeader.module.css";

export interface Crumb {
  label: string;
  to?: string;
}

interface Props {
  title: ReactNode;
  /** Where this page sits, outermost first; the page itself is the title. */
  crumbs?: Crumb[];
  meta?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, crumbs, meta, actions }: Props) {
  return (
    <header className={styles.header}>
      <div className={styles.titles}>
        {crumbs && crumbs.length > 0 && (
          <nav aria-label="Breadcrumb">
            <ol className={styles.crumbs}>
              {crumbs.map((crumb) => (
                <li key={crumb.label}>
                  {crumb.to ? <Link to={crumb.to}>{crumb.label}</Link> : crumb.label}
                  <ChevronRight size={12} aria-hidden />
                </li>
              ))}
            </ol>
          </nav>
        )}
        <h1>{title}</h1>
        {meta && <div className={styles.meta}>{meta}</div>}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </header>
  );
}
