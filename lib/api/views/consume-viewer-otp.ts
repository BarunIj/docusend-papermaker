type OtpStore = {
  deleteMany(args: {
    where: { identifier: string; token: string; expires: { gt: Date } };
  }): Promise<{ count: number }>;
};

export async function consumeViewerOtp(
  store: OtpStore,
  identifier: string,
  code: unknown,
): Promise<boolean> {
  // These values come from a request. Only allow an exact six-digit token.
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return false;

  // Match and delete in one statement so simultaneous submissions cannot
  // both redeem the code.
  const { count } = await store.deleteMany({
    where: { identifier, token: code, expires: { gt: new Date() } },
  });
  return count === 1;
}
