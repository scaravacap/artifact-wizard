import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, type Me } from './api';

interface MeState {
  me?: Me;
  error?: string;
}

const Ctx = createContext<MeState>({});

export function MeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<MeState>({});
  useEffect(() => {
    api
      .me()
      .then((me) => setState({ me }))
      .catch((e: Error) => setState({ error: e.message }));
  }, []);
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export const useMe = () => useContext(Ctx);
