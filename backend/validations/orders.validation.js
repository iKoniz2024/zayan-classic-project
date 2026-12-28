const { z } = require("zod");

const CHECKOUT_SESSION_ID_REGEX = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[A-Za-z0-9_-]{20,64})$/i;
const CHECKOUT_SESSION_SECRET_REGEX = /^[A-Za-z0-9_-]{24,128}$/;

const createOrderSchema = z.object({
    checkoutSessionId: z.string().trim().regex(CHECKOUT_SESSION_ID_REGEX, "Invalid checkout session ID").optional(),
    checkoutSessionSecret: z.string().trim().regex(CHECKOUT_SESSION_SECRET_REGEX, "Invalid checkout session secret").optional(),
    paymentMethod: z.enum(
        ["Cash on Delivery"],
        {
            error: "Only Cash on Delivery is supported"
        }
    ),

    deliveryArea: z.enum(["inside_dhaka", "outside_dhaka"]),

    shippingAddress: z.object({
        fullName: z.string().min(2, "Full name is required"),
        phone: z.string().min(11, "Phone number is required"),
        email: z.string().trim().optional().refine(val => !val || z.string().email().safeParse(val).success, {
            message: "Invalid email address"
        }).default(""),
        address: z.string().min(5, "Address is required"),
        city: z.string().min(2, "City is required")
    })
});

const createGuestOrderSchema = z.object({
    checkoutSessionId: z.string().trim().regex(CHECKOUT_SESSION_ID_REGEX, "Invalid checkout session ID").optional(),
    checkoutSessionSecret: z.string().trim().regex(CHECKOUT_SESSION_SECRET_REGEX, "Invalid checkout session secret").optional(),
    items: z.array(z.object({
        productId: z.string().min(1),
        quantity: z.number().int("Quantity must be a whole number").min(1),
        size: z.string().optional().default(""),
        color: z.string().optional().default(""),
        colorImage: z.string().optional().default("")
    })).min(1, "At least one item is required"),

    paymentMethod: z.enum(
        ["Cash on Delivery"],
        {
            error: "Only Cash on Delivery is supported"
        }
    ),

    deliveryArea: z.enum(["inside_dhaka", "outside_dhaka"]),

    shippingAddress: z.object({
        fullName: z.string().min(2, "Full name is required"),
        phone: z.string().min(11, "Phone number is required"),
        email: z.string().trim().optional().refine(val => !val || z.string().email().safeParse(val).success, {
            message: "Invalid email address"
        }).default(""),
        address: z.string().min(5, "Address is required"),
        city: z.string().min(2, "City is required")
    })
});

const updateOrderStatusSchema = z.object({
    orderStatus: z.enum(
        ["pending", "confirmed", "processing", "shipped", "delivered", "cancelled"],
        {
            error: "Invalid order status"
        }
    )
});

const trackOrderSchema = z.object({
    orderId: z
        .string({ error: "Order ID must be a string" })
        .trim()
        .min(4, "Order ID is required")
        .max(24, "Invalid Order ID")
        .regex(/^[a-fA-F0-9]{4,24}$/, "Invalid Order ID format"),
    phone: z
        .string({ error: "Phone number must be a string" })
        .trim()
        .min(7, "Phone number is required")
        .max(20, "Invalid phone number")
        .refine((v) => !v.includes("$"), "Invalid phone number"),
}).strict();

const abandonedCheckoutSchema = z.object({
    checkoutSessionId: z
        .string({ error: "checkoutSessionId is required" })
        .trim()
        .regex(CHECKOUT_SESSION_ID_REGEX, "Invalid or weak checkoutSessionId"),
    checkoutSessionSecret: z
        .string({ error: "checkoutSessionSecret is required" })
        .trim()
        .regex(CHECKOUT_SESSION_SECRET_REGEX, "Invalid or weak checkoutSessionSecret"),
    contact: z
        .object({
            fullName: z.string().trim().max(120).optional().default(""),
            phone: z
                .string()
                .trim()
                .max(20)
                .refine((v) => !v || (!v.includes("$") && v.replace(/\D/g, "").length >= 10), "Invalid phone number")
                .optional()
                .default(""),
            email: z
                .string()
                .trim()
                .max(160)
                .refine((v) => !v || z.string().email().safeParse(v).success, "Invalid email address")
                .optional()
                .default(""),
            city: z.string().trim().max(80).optional().default(""),
            deliveryArea: z.enum(["inside_dhaka", "outside_dhaka"]).optional().default("inside_dhaka"),
        })
        .strict()
        .refine((c) => Boolean(c.phone || c.email), {
            message: "At least a valid phone number or email is required",
        }),
    items: z
        .array(
            z
                .object({
                    productId: z.string().trim().regex(/^[a-fA-F0-9]{24}$/, "Invalid productId"),
                    title: z.string().trim().max(160).optional().default(""),
                    quantity: z.number().int().min(1).max(100),
                    size: z.string().trim().max(30).optional().default(""),
                    color: z.string().trim().max(40).optional().default(""),
                    price: z.number().finite().min(0).max(10000000).optional().default(0),
                })
                .strict()
        )
        .min(1, "At least one item is required")
        .max(30, "Too many items"),
    subtotal: z.number().finite().min(0).max(100000000).optional().default(0),
    consentGranted: z.boolean().optional().default(true),
}).strict();

module.exports = {
    createOrderSchema,
    createGuestOrderSchema,
    updateOrderStatusSchema,
    trackOrderSchema,
    abandonedCheckoutSchema
};