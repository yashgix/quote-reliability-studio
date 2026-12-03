import { Link, Navigate, Route, Routes } from "react-router";
import { EmptyState } from "./components/Feedback";
import { Shell } from "./components/Shell";
import { AccountRoute } from "./routes/AccountRoute";
import { AccountsRoute } from "./routes/AccountsRoute";
import { EvaluateRoute } from "./routes/EvaluateRoute";
import { InvestigationRoute } from "./routes/InvestigationRoute";
import { InvestigationsRoute } from "./routes/InvestigationsRoute";
import { NewInvestigationRoute } from "./routes/NewInvestigationRoute";

export function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Navigate to="/review" replace />} />
        <Route path="review" element={<AccountsRoute />} />
        <Route path="review/:accountId" element={<AccountRoute />} />
        <Route path="investigate" element={<InvestigationsRoute />} />
        <Route path="investigate/new" element={<NewInvestigationRoute />} />
        <Route path="investigate/:investigationId" element={<InvestigationRoute />} />
        <Route path="evaluate" element={<EvaluateRoute />} />
        <Route
          path="*"
          element={
            <EmptyState action={<Link to="/review">Go to Review</Link>}>
              This page does not exist.
            </EmptyState>
          }
        />
      </Route>
    </Routes>
  );
}
