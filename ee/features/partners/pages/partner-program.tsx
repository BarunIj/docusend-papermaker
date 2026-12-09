import Head from "next/head";

import AppLayout from "@/components/layouts/app";
import { Button } from "@/components/ui/button";

import { getPartnerPortalUrl } from "../lib/referrals";

export default function PartnerProgram() {
  const portal = getPartnerPortalUrl();
  return (
    <AppLayout>
      <Head>
        <title>Partner program | Papermark</title>
      </Head>
      <main className="mx-auto flex max-w-3xl flex-col items-start gap-4 px-4 py-10">
        <h1 className="text-2xl font-semibold">Partner program</h1>
        {portal ? (
          <>
            <p className="text-muted-foreground">
              Visit the partner portal to apply or manage your referrals.
            </p>
            <Button asChild>
              <a href={portal} target="_blank" rel="noopener noreferrer">
                Open partner portal
              </a>
            </Button>
          </>
        ) : (
          <p className="text-muted-foreground">
            Your Papermark instance has no partner portal configured.
          </p>
        )}
      </main>
    </AppLayout>
  );
}
