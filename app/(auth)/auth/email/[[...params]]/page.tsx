import { siteUrl } from "@/lib/site-url";
import { Metadata } from "next";

import EmailVerificationClient from "./page-client";

const data = {
  description: "Verify your login to DocuSend PaperMaker",
  title: "Verify Login | DocuSend PaperMaker",
  url: "/auth/email",
};

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: data.title,
  description: data.description,
  openGraph: {
    title: data.title,
    description: data.description,
    url: data.url,
    siteName: "DocuSend PaperMaker",
    images: [
      {
        url: "/api/og?title=Secure%20document%20sharing",
        width: 800,
        height: 600,
      },
    ],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: data.title,
    description: data.description,
    images: ["/api/og?title=Secure%20document%20sharing"],
  },
};

export default async function EmailVerificationPage() {
  return <EmailVerificationClient />;
}
