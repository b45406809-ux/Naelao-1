// Tells the owner about tickets that have been open too long.
export async function execute(step, ctx) {
    const answer = await step.do("open tickets", () => ctx.gadgets.list("list-open", "desk", "tickets", { filter: { status: "open" } }));
    const late = answer.result.structuredContent.filter((ticket) => ticket.hours_open >= 24);
    if (late.length) {
        await step.do("tell the owner", () => ctx.tools.call("notify-late", "notify.owner", {
            event_id: "late-tickets", message: `${late.length} support tickets have waited a day: ${late.map((ticket) => ticket.title).join(", ")}`
        }));
    }
    return { late: late.length };
}
//# sourceMappingURL=chase.js.map