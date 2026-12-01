import { useState } from "react";

import { toast } from "sonner";
import { useSWRConfig } from "swr";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";

export function RequestListSettingsCard({
  teamId,
  dataroomId,
  requestListEnabled,
}: {
  teamId: string;
  dataroomId: string;
  requestListEnabled: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const { mutate } = useSWRConfig();
  const key = `/api/teams/${teamId}/datarooms/${dataroomId}`;
  async function setEnabled(enabled: boolean) {
    setSaving(true);
    try {
      const response = await fetch(key, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestListEnabled: enabled }),
      });
      if (!response.ok) throw new Error();
      await mutate(key);
      await mutate(`${key}/request-list`);
    } catch {
      toast.error("Could not save request list settings.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Request list</CardTitle>
        <CardDescription>
          Let verified visitors see and respond to requests assigned to them.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center justify-between gap-3">
        <label htmlFor="request-list-enabled" className="text-sm">
          Show requests to assigned visitors
        </label>
        <Switch
          id="request-list-enabled"
          checked={requestListEnabled}
          disabled={saving}
          onCheckedChange={setEnabled}
        />
      </CardContent>
    </Card>
  );
}
