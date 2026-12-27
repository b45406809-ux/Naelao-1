// The token and header helpers are shared with the Spaces worker, which serves the unsubscribe link.
export { signUnsubscribeToken, unsubscribeHeaders, verifyUnsubscribeToken, type UnsubscribeScope } from "@naelao/webhooks";
