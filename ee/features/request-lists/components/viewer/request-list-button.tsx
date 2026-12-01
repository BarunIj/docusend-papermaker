import { ListChecksIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { VIEWER_TOGGLE_REQUEST_LIST_EVENT } from "../../lib/events";

export function RequestListButton({ className }: { className?: string }) {
  return (
    <Button
      size="icon"
      variant="ghost"
      className={className}
      title="Requests"
      aria-label="Open request list"
      onClick={() =>
        window.dispatchEvent(new Event(VIEWER_TOGGLE_REQUEST_LIST_EVENT))
      }
    >
      <ListChecksIcon className="h-4 w-4" />
    </Button>
  );
}
