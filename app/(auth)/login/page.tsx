import { Metadata } from "next";

import hanko from "@/lib/hanko";
import { siteUrl } from "@/lib/site-url";

import { GTMComponent } from "@/components/gtm-component";

import LoginClient from "./page-client";

const data = {
  description: "Login to DocuSend PaperMaker",
  title: "Login | DocuSend PaperMaker",
  url: "/login",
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

export default function LoginPage() {
  return (
    <>
      <GTMComponent />
      <LoginClient passkeysEnabled={Boolean(hanko)} />
    </>
  );
}
