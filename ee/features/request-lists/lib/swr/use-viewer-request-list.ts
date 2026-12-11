import useSWR from "swr";

export type ViewerRequestTask = {
  id: string;
  title: string;
  description: string | null;
  type: "TODO" | "ACKNOWLEDGE" | "UPLOAD";
  status: "OPEN" | "IN_PROGRESS" | "SUBMITTED" | "COMPLETED";
  dueDate: string | null;
};

type ViewerList = { tasks: ViewerRequestTask[]; frozen: boolean };

export function useViewerRequestList({
  linkId,
  dataroomId,
  viewerId,
  isPreview,
  requestedTaskId,
}: {
  linkId?: string | null;
  dataroomId?: string | null;
  viewerId?: string | null;
  isPreview?: boolean | null;
  requestedTaskId?: string | null;
}) {
  const key =
    linkId && dataroomId && viewerId && !isPreview
      ? `/api/request-lists/viewer?${new URLSearchParams({
          linkId,
          dataroomId,
          ...(requestedTaskId ? { taskId: requestedTaskId } : {}),
        })}`
      : null;
  const { data, isLoading, error, mutate } = useSWR<ViewerList | null>(
    key,
    async (url: string) => {
      const response = await fetch(url, { cache: "no-store" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Could not load your requests.");
      return response.json();
    },
    {
      dedupingInterval: 10_000,
      revalidateOnFocus: true,
      shouldRetryOnError: false,
    },
  );
  return {
    enabled: !error && !!data && data.tasks.length > 0,
    data,
    isLoading,
    error,
    mutate,
    key,
  };
}
