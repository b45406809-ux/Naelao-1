/** NMB-4: twelve facts planted in a year of an owner's notes, used by the store test and the live recall test. */
/** [subject, what about it, value, later value, question in ordinary words] */
export const PLANTED: Array<[string, string, string, string, string]> = [
  ["dentist", "is", "Dr. Okafor", "Dr. Lindqvist", "who is my dentist?"],
  ["landlord", "is", "Sam Reyes", "Ana Petrov", "what's my landlord called"],
  ["accountant", "is", "Dana Levi", "Kofi Mensah", "can you remind me who the accountant is"],
  ["shop", "closes on", "Mondays", "Tuesdays", "which day does the shop close?"],
  ["invoices", "are sent in", "euros", "pounds", "what currency do we send invoices in"],
  ["delivery van", "registration is", "AB12 CDE", "XY34 ZKL", "what is the registration of the delivery van"],
  ["supplier for flour", "is", "Moinho Alto", "Farinha Sul", "who is our flour supplier"],
  ["card reader", "provider is", "SumUp", "Square", "which card reader provider do we use"],
  ["wifi network", "is named", "BakeryNet", "OvenNet", "what's the wifi network name"],
  ["insurance", "renews in", "March", "September", "when does the insurance renew"],
  ["oven", "service company is", "HeatFix", "Calor Lda", "who services the oven"],
  ["market stall", "is at", "Praça Nova", "Largo do Rio", "where is the market stall"],
];

/** Written before any tuning and never tuned on: the same facts asked another way. */
export const HELD_OUT = ["tell me the dentist", "who's the landlord these days", "I need the accountant's name", "shop closing day?",
  "which currency are invoices in", "delivery van registration number please", "where do we buy flour from", "card reader company?",
  "what is our wifi called", "insurance renewal month", "oven service company", "market stall location"];

/** Written after the 2026-12-27 change to what the pick is offered, and run once: nothing was tuned on these. */
export const FRESH = ["My tooth hurts, who do I call?", "Who do I pay rent to?", "Who does our books?", "Can I come in for bread on Tuesday or are we shut?",
  "What money do we bill customers in?", "I got a parking ticket, what plate is on the van?", "Who sells us our flour?", "Which machine company takes our card payments?",
  "A guest wants to get online, which network?", "When do we have to renew our cover?", "The oven is broken, who fixes it?", "Where do we set up on market day?"];

/** Questions the year of notes does not answer: nothing should come back. */
export const UNANSWERED = ["What's my blood type?", "Who is our lawyer?", "When is my sister's birthday?", "What's the alarm code?", "Which bank do we use?", "Where did I park?",
  "What time does the baker start?", "Who designed our logo?", "What is the rent each month?", "Do we have a parrot?", "Which day is the fish market?", "What's our website address?"];
