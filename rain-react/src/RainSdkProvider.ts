import { RainError, type RainSdk } from "@rainxyz/core";
import { createContext, createElement, type ReactNode, useContext } from "react";

const RainSdkContext = createContext<RainSdk | null>(null);

export interface RainSdkProviderProps {
  sdk: RainSdk;
  children?: ReactNode;
}

/** Makes a built `RainSdk` available to the hooks below it. */
export function RainSdkProvider({ sdk, children }: RainSdkProviderProps): ReactNode {
  return createElement(RainSdkContext.Provider, { value: sdk }, children);
}

/** The `RainSdk` from the nearest {@link RainSdkProvider}; throws `InvalidConfig` outside one. */
export function useRainSdk(): RainSdk {
  const sdk = useContext(RainSdkContext);
  if (!sdk) throw new RainError.InvalidConfig("useRainSdk must be called inside <RainSdkProvider>");
  return sdk;
}
