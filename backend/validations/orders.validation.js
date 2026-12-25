const { z } = require("zod");

const createOrderSchema = z.object({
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

module.exports = {
    createOrderSchema,
    createGuestOrderSchema,
    updateOrderStatusSchema,
    trackOrderSchema
};