import { createContext, useContext, useEffect, useState } from "react";

const STORAGE_KEY = "selected-account";

export const SelectedAccountContext = createContext<number | undefined>(undefined);

export const useSelectedAccount = () => useContext(SelectedAccountContext);

function readStored(): number | undefined {
  const stored = Number(window.localStorage.getItem(STORAGE_KEY));
  return Number.isInteger(stored) && stored > 0 ? stored : undefined;
}

/** The account last opened in Review, remembered across views and reloads. */
export function useRememberedAccount(routeAccountId: number | undefined): number | undefined {
  const [selected, setSelected] = useState(readStored);
  if (routeAccountId !== undefined && routeAccountId !== selected) setSelected(routeAccountId);
  useEffect(() => {
    if (selected !== undefined) window.localStorage.setItem(STORAGE_KEY, String(selected));
  }, [selected]);
  return selected;
}
