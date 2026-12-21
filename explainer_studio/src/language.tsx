import React, { createContext, useContext } from "react";

export type StudioLang = "zh" | "en";

const LanguageContext = createContext<StudioLang>("zh");

export function normalizeStudioLang(lang?: string | null): StudioLang {
  return String(lang || "").trim().toLowerCase().startsWith("en") ? "en" : "zh";
}

export const LanguageProvider: React.FC<{
  language?: string | null;
  children: React.ReactNode;
}> = ({ language, children }) => (
  <LanguageContext.Provider value={normalizeStudioLang(language)}>
    {children}
  </LanguageContext.Provider>
);

export function useStudioLang(): StudioLang {
  return useContext(LanguageContext);
}
