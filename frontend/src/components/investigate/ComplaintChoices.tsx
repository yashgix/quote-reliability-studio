import { useComplaints } from "../../lib/queries";
import { ErrorNotice } from "../Feedback";
import { Tag } from "../Tag";
import styles from "./ComplaintChoices.module.css";

interface Props {
  accountId: number;
  disabled: boolean;
  onChoose: (text: string) => void;
}

/** Seeded broker complaints for a synthetic account; choosing one starts an investigation right away. */
export function ComplaintChoices({ accountId, disabled, onChoose }: Props) {
  const complaints = useComplaints(accountId);
  if (complaints.isError) {
    return <ErrorNotice error={complaints.error} title="Complaints not loaded" />;
  }
  if (!complaints.data?.length) return null;
  return (
    <div className={styles.wrap}>
      <span className="label">Choose a complaint</span>
      <ul className={styles.list}>
        {complaints.data.map((complaint) => (
          <li key={complaint.id}>
            <button
              type="button"
              className={styles.choice}
              disabled={disabled}
              onClick={() => onChoose(complaint.text)}
            >
              <span>{complaint.text}</span>
              <Tag>Simulated complaint</Tag>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
