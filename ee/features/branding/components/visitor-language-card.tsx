import {
  SUPPORTED_LOCALES,
  type SupportedLocaleCode,
  asSupportedLocale,
} from "@/lib/i18n/locales";

export function VisitorLanguageCard({
  defaultLanguage,
  onDefaultLanguageChange,
  hasAccess,
}: {
  defaultLanguage: SupportedLocaleCode;
  onDefaultLanguageChange: (value: SupportedLocaleCode) => void;
  hasAccess: boolean;
}) {
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      Visitor language
      <select
        className="h-9 rounded-md border bg-background px-2"
        value={defaultLanguage}
        disabled={!hasAccess}
        onChange={(event) => {
          const locale = asSupportedLocale(event.target.value);
          if (locale) onDefaultLanguageChange(locale);
        }}
      >
        {SUPPORTED_LOCALES.map((locale) => (
          <option key={locale.code} value={locale.code}>
            {locale.nativeName}
          </option>
        ))}
      </select>
      <span className="text-xs font-normal text-muted-foreground">
        {hasAccess
          ? "Applies to the data room and its access screen."
          : "Custom visitor language is unavailable on this plan."}
      </span>
    </label>
  );
}
