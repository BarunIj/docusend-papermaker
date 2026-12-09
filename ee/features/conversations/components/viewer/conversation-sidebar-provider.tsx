"use client";

import { createContext, useContext, useMemo, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";

const Context = createContext<{
  isOpen: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
} | null>(null);

export function useConversationSidebarSafe() {
  return useContext(Context);
}

export function ConversationSidebarProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const context = useMemo(() => ({ isOpen, setOpen }), [isOpen]);
  return <Context.Provider value={context}>{children}</Context.Provider>;
}

export function ConversationSidebarLayout({
  children,
}: {
  children: ReactNode;
}) {
  const context = useConversationSidebarSafe();
  return (
    <div
      className={
        context?.isOpen
          ? "transition-[padding] duration-300 md:pr-[400px]"
          : "transition-[padding] duration-300"
      }
    >
      {children}
    </div>
  );
}
