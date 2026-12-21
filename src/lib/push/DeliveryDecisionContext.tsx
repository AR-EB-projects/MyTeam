"use client";

import { createContext, type ReactNode } from "react";

export const DeliveryDecisionContext = createContext<boolean>(true);

export function DeliveryDecisionProvider({ deliveryDisabled, children }: { deliveryDisabled: boolean; children: ReactNode }) {
  return <DeliveryDecisionContext.Provider value={deliveryDisabled !== false}>{children}</DeliveryDecisionContext.Provider>;
}
