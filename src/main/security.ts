export function isTrustedInvocation(
  senderId: number, expectedId: number, isMainFrame: boolean, frameUrl: string, appUrl: string,
  args: unknown[]
): boolean {
  return senderId === expectedId && isMainFrame && frameUrl === appUrl && args.length === 0
}
