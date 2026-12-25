const { ObjectId } = require("mongodb");
const { getDB } = require("../config/db");
const {
    withCache,
    clearCache,
    clearCacheKeys,
    clearCacheByPrefix,
    buildProductsCatalog: getProductsCatalog,
    getBestSellingIds
} = require("../utils/cache");

const isValidCacheableId = (id) => {
    if (!id) return false;
    const str = String(id).trim();
    return ObjectId.isValid(str) || /^\d+$/.test(str);
};

const invalidateProductCaches = (id) => {
    clearCacheKeys([
        "productsCatalog",
        "newArrivals",
        "flashSaleProducts",
        "bestSellingProducts",
        "bestSellingIdsSet",
        "featuredProducts",
        "latestReviews",
        "categoriesWithCounts"
    ]);
    if (id) {
        clearCache(`product_${id}`);
    }
    clearCacheByPrefix("related_");
};
const { buildIdQuery } = require("../utils/buildIdQuery");
const { processProductImages, safeDeleteCloudinaryImage } = require("../utils/imageStorage");

const createProduct = async (req, res) => {
    try {
        const db = getDB();
        const productsCollection = db.collection("products");

        const {
            title,
            description,
            category,
            price,
            discountPercentage,
            stock,
            tags,
            brand,
            weight,
            dimensions,
            warrantyInformation,
            shippingInformation,
            returnPolicy,
            minimumOrderQuantity,
            sizes,
            sizeMeasurements,
            colors,
            images,
            thumbnail
        } = req.body;

        const normalizedPrice = Number(price ?? 0);
        const normalizedDiscountPercentage = Number(discountPercentage ?? 0);
        const normalizedStock = Number(stock ?? 0);
        const normalizedMinimumOrderQuantity = Number(minimumOrderQuantity ?? 1);

        const processedImgs = await processProductImages({ thumbnail, images, colors, sizeChart: req.body.sizeChart });

        const newProduct = {
            title,
            description,
            category,
            price: normalizedPrice,
            discountPercentage: normalizedDiscountPercentage,
            rating: 0,
            stock: normalizedStock,
            tags,
            brand,
            sku: `SKU-${Date.now()}`,
            weight: Number(weight ?? 0),

            dimensions: {
                width: dimensions?.width || null,
                height: dimensions?.height || null,
                depth: dimensions?.depth || null
            },

            warrantyInformation,
            shippingInformation,

            availabilityStatus: normalizedStock > 0
                ? "In Stock"
                : "Out of Stock",

            reviews: [],

            returnPolicy,
            minimumOrderQuantity: normalizedMinimumOrderQuantity,
            sizes: sizes || [],
            sizeMeasurements: sizeMeasurements || [],
            colors: processedImgs.colors || [],

            meta: {
                createdAt: new Date(),
                updatedAt: new Date(),
                barcode: "",
                qrCode: ""
            },

            images: processedImgs.images,
            thumbnail: processedImgs.thumbnail,
            ...(processedImgs.sizeChart !== undefined && { sizeChart: processedImgs.sizeChart })
        };

        const result = await productsCollection.insertOne(newProduct);
        invalidateProductCaches();

        res.status(201).send({
            message: "Product created successfully",
            insertedId: result.insertedId
        });

    } catch (error) {
        console.log(error);
        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const getBestSellingProductsInternal = async (db) => {
    const ordersCollection = db.collection("orders");

    let products = await ordersCollection
        .aggregate([
            { $match: { orderStatus: { $nin: ["cancelled", "returned"] } } },
            { $unwind: "$items" },
            {
                $project: {
                    productId: {
                        $cond: {
                            if: { $eq: [{ $type: "$items.productId" }, "string"] },
                            then: {
                                $convert: {
                                    input: "$items.productId",
                                    to: "objectId",
                                    onError: "$items.productId",
                                    onNull: "$items.productId"
                                }
                            },
                            else: "$items.productId"
                        }
                    },
                    quantity: "$items.quantity"
                }
            },
            {
                $group: {
                    _id: "$productId",
                    totalSold: { $sum: "$quantity" }
                }
            },
            { $match: { totalSold: { $gt: 0 } } },
            { $sort: { totalSold: -1 } },
            { $limit: 12 },
            {
                $lookup: {
                    from: "products",
                    localField: "_id",
                    foreignField: "_id",
                    as: "product"
                }
            },
            { $unwind: "$product" },
            {
                $replaceRoot: {
                    newRoot: {
                        $mergeObjects: ["$product", { totalSold: "$totalSold" }]
                    }
                }
            },
            {
                $project: {
                    description: 0,
                    dimensions: 0,
                    reviews: 0,
                    images: 0,
                    sizeMeasurements: 0,
                    warrantyInformation: 0,
                    shippingInformation: 0,
                    returnPolicy: 0,
                    meta: 0,
                    tags: 0,
                    sku: 0,
                    weight: 0,
                    availabilityStatus: 0,
                    minimumOrderQuantity: 0
                }
            }
        ])
        .toArray();

    return products.map(product => ({
        ...product,
        colors: (product.colors || []).map(c => ({
            name: c.name,
            hex: c.hex,
            image: c.image && c.image !== product.thumbnail ? c.image : undefined
        })),
        badge: "best-seller"
    }));
};

const getAllProducts = async (req, res) => {
    try {
        const db = getDB();
        const parsedLimit = parseInt(req.query.limit, 10);
        const limit = Math.min(Math.max(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50, 1), 100);
        const parsedPage = parseInt(req.query.page, 10);
        const pageNum = Math.max(Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1, 1);

        const search = (req.query.search || "").trim();
        const category = (req.query.category || "").trim();
        const brand = (req.query.brand || "").trim();
        const sort = (req.query.sort || "").trim();
        const stockStatus = (req.query.stockStatus || "").trim();
        const discountStatus = (req.query.discountStatus || "").trim();

        // High-speed In-Memory Catalog Filter & Search (catalog is pre-sorted by _id: -1)
        const baseCatalog = await getProductsCatalog(db);
        let catalog = baseCatalog;
        let isDerivedArray = false;

        // Filter by category
        if (category) {
            const catArray = category.split(",").map(c => c.trim().toLowerCase()).filter(Boolean);
            if (catArray.length > 0) {
                catalog = catalog.filter(p => {
                    if (!p.category) return false;
                    const pCat = String(p.category).toLowerCase();
                    return catArray.includes(pCat);
                });
                isDerivedArray = true;
            }
        }

        // Filter by brand
        if (brand) {
            const cleanBrand = brand.toLowerCase();
            catalog = catalog.filter(p => (p.brand || "").toLowerCase() === cleanBrand);
            isDerivedArray = true;
        }

        // Filter by stock status (used by AdminProducts)
        if (stockStatus === "in-stock") {
            catalog = catalog.filter(p => (Number(p.stock) || 0) > 10);
            isDerivedArray = true;
        } else if (stockStatus === "low-stock") {
            catalog = catalog.filter(p => {
                const s = Number(p.stock) || 0;
                return s > 0 && s <= 10;
            });
            isDerivedArray = true;
        } else if (stockStatus === "out-of-stock") {
            catalog = catalog.filter(p => (Number(p.stock) || 0) === 0);
            isDerivedArray = true;
        }

        // Filter by discount status (used by AdminProducts)
        if (discountStatus === "with-discount") {
            catalog = catalog.filter(p => (Number(p.discountPercentage) || 0) > 0);
            isDerivedArray = true;
        } else if (discountStatus === "no-discount") {
            catalog = catalog.filter(p => (Number(p.discountPercentage) || 0) === 0);
            isDerivedArray = true;
        }

        // Search by title, brand, category
        if (search) {
            const searchTerms = search.toLowerCase().split(/\s+/).filter(Boolean);
            if (searchTerms.length > 0) {
                catalog = catalog.filter(p => {
                    const pTitle = (p.title || "").toLowerCase();
                    const pBrand = (p.brand || "").toLowerCase();
                    const pCat = (p.category || "").toLowerCase();
                    return searchTerms.every(term =>
                        pTitle.includes(term) || pBrand.includes(term) || pCat.includes(term)
                    );
                });
                isDerivedArray = true;
            }
        }

        // Sorting: avoid cloning or re-sorting for default newest order (already sorted by _id: -1)
        if (sort === "asc") {
            catalog = (isDerivedArray ? catalog : [...catalog]).sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
        } else if (sort === "desc") {
            catalog = (isDerivedArray ? catalog : [...catalog]).sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
        }

        const totalProducts = catalog.length;
        const totalPages = Math.ceil(totalProducts / limit) || 1;
        const skip = (pageNum - 1) * limit;
        const paginatedProducts = catalog.slice(skip, skip + limit);

        return res.send({
            totalProducts,
            currentPage: pageNum,
            totalPages,
            products: paginatedProducts,
        });

    } catch (error) {
        console.error("getAllProducts error:", error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getSingleProduct = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const productsCollection = db.collection("products");

        if (!isValidCacheableId(id)) {
            return res.status(404).send({ message: "Product not found" });
        }

        const result = await withCache(`product_${id}`, 300, () => productsCollection.findOne(buildIdQuery(id)));

        if (!result) {
            return res.status(404).send({ message: "Product not found" });
        }

        res.send(result);
    } catch (error) {
        console.error(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getRelatedProducts = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();

        if (!isValidCacheableId(id)) {
            return res.status(404).send({ message: "Product not found" });
        }

        const cacheKey = `related_${id}`;
        const related = await withCache(cacheKey, 300, async () => {
            const catalog = await getProductsCatalog(db);
            const currentStrId = String(id).toLowerCase();
            const currentProduct = catalog.find(p => String(p._id).toLowerCase() === currentStrId);
            const category = currentProduct?.category ? String(currentProduct.category).toLowerCase() : "";

            let sameCategory = [];
            let otherProducts = [];

            for (const p of catalog) {
                if (String(p._id).toLowerCase() === currentStrId) continue;
                const pCat = p.category ? String(p.category).toLowerCase() : "";
                if (category && pCat === category) {
                    sameCategory.push(p);
                } else {
                    otherProducts.push(p);
                }
            }

            return [...sameCategory, ...otherProducts].slice(0, 12);
        });

        res.send(related);
    } catch (error) {
        console.error("getRelatedProducts error:", error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const updateProduct = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const productsCollection = db.collection("products");

        const processedImgs = await processProductImages({
            thumbnail: req.body.thumbnail,
            images: req.body.images,
            colors: req.body.colors,
            sizeChart: req.body.sizeChart,
        });

        const updatedFields = {
            ...req.body,
            ...(processedImgs.thumbnail !== undefined && { thumbnail: processedImgs.thumbnail }),
            ...(processedImgs.images !== undefined && { images: processedImgs.images }),
            ...(processedImgs.colors !== undefined && { colors: processedImgs.colors }),
            ...(processedImgs.sizeChart !== undefined && { sizeChart: processedImgs.sizeChart }),
            ...(req.body.price !== undefined && { price: Number(req.body.price) }),
            ...(req.body.discountPercentage !== undefined && { discountPercentage: Number(req.body.discountPercentage) }),
            ...(req.body.stock !== undefined && { stock: Number(req.body.stock) }),
            ...(req.body.weight !== undefined && { weight: Number(req.body.weight) }),
            ...(req.body.minimumOrderQuantity !== undefined && { minimumOrderQuantity: Number(req.body.minimumOrderQuantity) }),
            "meta.updatedAt": new Date()
        };

        const result = await productsCollection.updateOne(
            buildIdQuery(id),
            { $set: updatedFields }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({ message: "Product not found" });
        }

        invalidateProductCaches(id);
        res.send({ message: "Product updated successfully" });

    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const deleteProduct = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const productsCollection = db.collection("products");

        const existing = await productsCollection.findOne(buildIdQuery(id), {
            projection: { _id: 1, thumbnail: 1, images: 1, colors: 1, sizeChart: 1 }
        });
        const result = await productsCollection.deleteOne(buildIdQuery(id));

        if (result.deletedCount === 0) {
            return res.status(404).send({ message: "Product not found" });
        }

        if (existing) {
            const urls = new Set([
                existing.thumbnail,
                existing.sizeChart,
                ...(Array.isArray(existing.images) ? existing.images : []),
                ...(Array.isArray(existing.colors) ? existing.colors.map(c => c?.image) : []),
            ].filter(Boolean));
            for (const url of urls) {
                safeDeleteCloudinaryImage(db, url, existing._id).catch(() => {});
            }
        }

        invalidateProductCaches(id);
        res.send({ message: "Product deleted successfully" });

    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getFlashSaleProducts = async (req, res) => {
    try {
        const { products, maxStock } = await withCache("flashSaleProducts", 300, async () => {
            const db = getDB();
            const productsCollection = db.collection("products");

            let products = await productsCollection
                .aggregate([
                    {
                        $match: {
                            discountPercentage: { $gte: 50 },
                            stock: { $gt: 0 }
                        }
                    },
                    {
                        $project: {
                            description: 0,
                            dimensions: 0,
                            reviews: 0,
                            images: 0,
                            sizeMeasurements: 0,
                            warrantyInformation: 0,
                            shippingInformation: 0,
                            returnPolicy: 0,
                            meta: 0,
                            tags: 0,
                            sku: 0,
                            weight: 0,
                            availabilityStatus: 0,
                            minimumOrderQuantity: 0
                        }
                    },
                    {
                        $sort: {
                            discountPercentage: -1
                        }
                    },
                    {
                        $limit: 12
                    }
                ])
                .toArray();

            const maxStock = products.length > 0
                ? Math.max(...products.map(p => p.stock || 1))
                : 1;

            const cleanProducts = products.map(p => ({
                ...p,
                colors: (p.colors || []).map(c => ({
                    name: c.name,
                    hex: c.hex,
                    image: c.image && c.image !== p.thumbnail ? c.image : undefined
                }))
            }));

            return { products: cleanProducts, maxStock };
        });

        res.send({ products, maxStock });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getBestSellingProducts = async (req, res) => {
    try {
        const result = await withCache("bestSellingProducts", 300, async () => {
            const db = getDB();
            return await getBestSellingProductsInternal(db);
        });

        res.send({ products: result });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getNewArrivals = async (req, res) => {
    try {
        const products = await withCache("newArrivals", 300, async () => {
            const db = getDB();
            const productsCollection = db.collection("products");

            const prods = await productsCollection
                .find({ stock: { $gt: 0 } })
                .project({
                    description: 0,
                    dimensions: 0,
                    reviews: 0,
                    images: 0,
                    sizeMeasurements: 0,
                    warrantyInformation: 0,
                    shippingInformation: 0,
                    returnPolicy: 0,
                    meta: 0,
                    tags: 0,
                    sku: 0,
                    weight: 0,
                    availabilityStatus: 0,
                    minimumOrderQuantity: 0
                })
                .sort({
                    _id: -1
                })
                .limit(12)
                .toArray();

            return prods.map(p => ({
                ...p,
                colors: (p.colors || []).map(c => ({
                    name: c.name,
                    hex: c.hex,
                    image: c.image && c.image !== p.thumbnail ? c.image : undefined
                }))
            }));
        });

        res.send({ products });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getLatestReviews = async (req, res) => {
    try {
        const reviews = await withCache("latestReviews", 15, async () => {
            const db = getDB();
            const productsCollection = db.collection("products");

            // We only look at products that have reviews to reduce the pipeline size
            return await productsCollection.aggregate([
                { $match: { "reviews.0": { $exists: true } } },
                { $unwind: "$reviews" },
                { $replaceRoot: { newRoot: { $mergeObjects: ["$reviews", { productName: "$title" }] } } },
                { $sort: { date: -1 } },
                { $limit: 10 }
            ]).toArray();
        });

        res.send({ reviews });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getFeaturedProducts = async (req, res) => {
    try {
        const products = await withCache("featuredProducts", 15, async () => {
            const db = getDB();
            const productsCollection = db.collection("products");

            return await productsCollection
                .find({})
                .project({
                    description: 0,
                    dimensions: 0,
                    reviews: 0,
                    images: 0,
                    sizeMeasurements: 0,
                    warrantyInformation: 0,
                    shippingInformation: 0,
                    returnPolicy: 0,
                    meta: 0,
                    tags: 0,
                    sku: 0,
                    weight: 0,
                    availabilityStatus: 0,
                    minimumOrderQuantity: 0
                })
                .sort({ rating: -1 })
                .limit(20)
                .toArray();
        });

        res.send({ products });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

module.exports = {
    createProduct,
    getAllProducts,
    getSingleProduct,
    getRelatedProducts,
    updateProduct,
    deleteProduct,
    getFlashSaleProducts,
    getBestSellingProducts,
    getNewArrivals,
    getLatestReviews,
    getFeaturedProducts
};