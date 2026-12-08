import { marketingUrl, siteUrl } from "@/lib/site-url";
import React from "react";

import {
  Body,
  Button,
  Container,
  Head,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Tailwind,
  Text,
} from "react-email";

import { Footer } from "./shared/footer";

export default function CustomDomainSetup({
  name = "there",
  currentPlan = "Free",
  hasAccess = false,
}: {
  name?: string;
  currentPlan?: string;
  hasAccess?: boolean;
}) {
  const getPlanInfo = () => {
    if (hasAccess) {
      return {
        title: "Your custom domain is ready to set up! 🎉",
        subtitle: `Great news! Your ${currentPlan} plan includes custom domain access.`,
      };
    } else {
      return {
        title: "Interested in custom domains? 🚀",
        subtitle:
          "Learn how custom domains can enhance your document sharing experience.",
      };
    }
  };

  const { title, subtitle } = getPlanInfo();

  return (
    <Html>
      <Head />
      <Preview>Your DocuSend PaperMaker custom domain set up</Preview>
      <Tailwind>
        <Body className="mx-auto my-auto bg-white font-sans">
          <Container className="mx-auto my-10 w-[465px] p-5">
            <Text className="mx-0 mb-8 mt-4 p-0 text-center text-2xl font-normal">
              <span className="font-bold tracking-tighter">DocuSend PaperMaker</span>
            </Text>
            <Text className="mx-0 my-7 p-0 text-center text-xl font-semibold text-black">
              {title}
            </Text>
            <Text className="text-sm leading-6 text-black">Hi {name},</Text>
            <Text className="text-sm leading-6 text-black">{subtitle}</Text>

            {!hasAccess && (
              <>
                <Text className="text-sm leading-6 text-black">
                  <strong>Custom domains are available: </strong>
                </Text>
                <ul className="list-inside list-disc text-sm">
                  <li>
                    <strong>Business:</strong> Custom domain for documents
                  </li>
                  <li>
                    <strong>Data Rooms:</strong> Custom domain for data rooms
                  </li>
                  <li>
                    <strong>Data Rooms Plus:</strong> Unlimited custom domains
                    for data rooms and documents
                  </li>
                </ul>
              </>
            )}

            <Text className="text-sm leading-6 text-black">
              <strong>Setting up your custom domain:</strong>
            </Text>
            <ol className="list-inside list-decimal text-sm">
              <li>Choose your subdomain (e.g. docs.yourcompany.com)</li>
              <li>Add the DNS record shown in your domain settings.</li>
              <li>Configure the domain in your DocuSend PaperMaker settings</li>
              <li>Start sharing with your branded domain!</li>
            </ol>

            <Section className="my-8 text-center">
              {hasAccess ? (
                <Button
                  className="rounded bg-black text-center text-xs font-semibold text-white no-underline"
                  href={`${siteUrl}/settings/domains`}
                  style={{ padding: "12px 20px" }}
                >
                  Set up your custom domain
                </Button>
              ) : (
                <Button
                  className="rounded bg-black text-center text-xs font-semibold text-white no-underline"
                  href={`${siteUrl}/settings/billing/upgrade`}
                  style={{ padding: "12px 20px" }}
                >
                  Upgrade to use custom domains
                </Button>
              )}
            </Section>

            <Text className="text-sm leading-6 text-black">
              {hasAccess ? (
                <>
                  Need help? Check out our{" "}
                  <Link
                    href={`${marketingUrl}/docs/custom-domains`}
                    className="font-medium text-blue-600 no-underline"
                  >
                    custom domain documentation
                  </Link>{" "}
                  or reply to this email - we&apos;re here to help!
                </>
              ) : (
                <>
                  Want to learn more about our plans?{" "}
                  <Link
                    href={`${siteUrl}/settings/billing/upgrade`}
                    className="font-medium text-blue-600 no-underline"
                  >
                    View pricing
                  </Link>{" "}
                  or reply to this email if you have any questions!
                </>
              )}
            </Text>

            <Footer footerText="If you have any questions about setting up your custom domain, simply reply to this email. We'd love to help you get started!" />
          </Container>
        </Body>
      </Tailwind>
    </Html>
  );
}
