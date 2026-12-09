import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const DRAFT_TEAM_BRAND_ID = "__draft_brand__";

type BrandOption = { id: string; name: string };

export function nextTeamBrandName(brands: BrandOption[]) {
  const names = new Set(brands.map(({ name }) => name.toLowerCase()));
  if (!names.has("new brand")) return "New Brand";
  let next = 2;
  while (names.has(`new brand ${next}`)) next++;
  return `New Brand ${next}`;
}

export function TeamBrandSwitcher({
  brands,
  selectedBrandId,
  defaultBrandId,
  brandName,
  onBrandNameChange,
  onSelect,
  onCreate,
  onSetDefault,
  onDelete,
  disabled,
}: {
  brands: BrandOption[];
  selectedBrandId: string | null;
  defaultBrandId: string | null;
  brandName: string;
  onBrandNameChange: (name: string) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onSetDefault: () => void;
  onDelete: () => void;
  disabled?: boolean;
}) {
  const draft = selectedBrandId === DRAFT_TEAM_BRAND_ID;
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-lg border p-3">
      <label className="grid gap-1 text-sm font-medium">
        Brand
        <select
          className="h-9 rounded-md border bg-background px-2"
          value={selectedBrandId ?? ""}
          disabled={disabled}
          onChange={(event) => onSelect(event.target.value)}
        >
          {!selectedBrandId && (
            <option value="" disabled>
              Select a brand
            </option>
          )}
          {brands.map((brand) => (
            <option value={brand.id} key={brand.id}>
              {brand.name}
              {brand.id === defaultBrandId ? " (default)" : ""}
            </option>
          ))}
          {draft && <option value={DRAFT_TEAM_BRAND_ID}>New brand</option>}
        </select>
      </label>
      {(selectedBrandId || draft) && (
        <label className="grid gap-1 text-sm font-medium">
          Name
          <Input
            maxLength={80}
            value={brandName}
            onChange={(event) => onBrandNameChange(event.target.value)}
            disabled={disabled}
          />
        </label>
      )}
      <Button
        variant="outline"
        type="button"
        onClick={onCreate}
        disabled={disabled || draft}
      >
        New brand
      </Button>
      {selectedBrandId && !draft && (
        <>
          {selectedBrandId !== defaultBrandId && (
            <Button
              variant="outline"
              type="button"
              onClick={onSetDefault}
              disabled={disabled}
            >
              Set as default
            </Button>
          )}
          <Button
            variant="outline"
            type="button"
            onClick={onDelete}
            disabled={disabled}
          >
            Delete
          </Button>
        </>
      )}
    </div>
  );
}
