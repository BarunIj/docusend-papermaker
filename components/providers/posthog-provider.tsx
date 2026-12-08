import { getSession } from "next-auth/react";
import posthog from "posthog-js";
import { PostHogProvider } from "posthog-js/react";

import { getPostHogConfig } from "@/lib/posthog";
import { CustomUser } from "@/lib/types";

const config = getPostHogConfig();

if (typeof window !== "undefined" && config) {
  posthog.init(config.key, {
    api_host: config.host,
    disable_session_recording: true,
    autocapture: false,
    loaded: (client) => {
      if (process.env.NODE_ENV === "development") client.debug();
      getSession()
        .then((session) => {
          const user = session?.user as CustomUser | undefined;
          if (user) {
            client.identify(user.email ?? user.id, {
              email: user.email,
              userId: user.id,
            });
          } else {
            client.reset();
          }
        })
        .catch(() => {});
    },
  });
}

export function PostHogCustomProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!config) return <>{children}</>;

  return <PostHogProvider client={posthog}>{children}</PostHogProvider>;
}
