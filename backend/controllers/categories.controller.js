const { getDB } = require("../config/db");
const { ObjectId } = require("mongodb");
const { withCache, clearCache, clearCacheByPrefix } = require("../utils/cache");

const invalidateCategoryCaches = () => {
    clearCache("categoriesWithCounts");
    clearCache("productsCatalog");
    clearCacheByPrefix("categories_");
};
const { buildIdQuery } = require("../utils/buildIdQuery");
const { processImage, safeDeleteCloudinaryImage } = require("../utils/imageStorage");

const createCategory = async (req, res) => {
    try {
        const db = getDB();
        const categoriesCollection = db.collection("categories");

        const category = {
            name: req.body.name.trim(),
            slug: req.body.slug.trim(),
            image: await processImage(req.body.image || "", "categories"),
            children: req.body.children || [],
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const result = await categoriesCollection.insertOne(category);
        invalidateCategoryCaches();

        res.status(201).send({
            message: "Category created successfully",
            insertedId: result.insertedId
        });

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const getCategoriesWithCounts = async (req, res) => {
    try {
        const categoriesWithCounts = await withCache("categoriesWithCounts", 300, async () => {
            const db = getDB();
            const categoriesCollection = db.collection("categories");
            const productsCollection = db.collection("products");

            const categories = await categoriesCollection.find().sort({ createdAt: -1 }).toArray();

            const countResult = await productsCollection.aggregate([
                { $group: { _id: "$category", count: { $sum: 1 } } }
            ]).toArray();

            const countMap = new Map(countResult.map(r => [r._id, r.count]));

            return categories.map(parent => {
                let totalCount = 0;
                for (const child of parent.children ?? []) {
                    for (const catSlug of child.categories ?? []) {
                        totalCount += countMap.get(catSlug) ?? 0;
                    }
                }
                return { ...parent, productCount: totalCount };
            });
        });

        res.send(categoriesWithCounts);
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getAllCategories = async (req, res) => {
    try {
        const db = getDB();
        const categoriesCollection = db.collection("categories");

        const page = req.query.page ? parseInt(req.query.page) : null;
        const limit = req.query.limit ? parseInt(req.query.limit) : null;
        const search = req.query.search || "";

        const query = {};
        if (search) {
            const escapedSearch = String(search).trim().slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            if (escapedSearch) {
                query.$or = [
                    { name: { $regex: escapedSearch, $options: "i" } },
                    { slug: { $regex: escapedSearch, $options: "i" } }
                ];
            }
        }

        const fetchCategories = async () => {
            if (page && limit) {
                const skip = (page - 1) * limit;
                const totalCategories = await categoriesCollection.countDocuments(query);

                const categories = await categoriesCollection
                    .find(query)
                    .sort({ createdAt: -1 })
                    .skip(skip)
                    .limit(limit)
                    .toArray();

                return {
                    totalCategories,
                    currentPage: page,
                    totalPages: Math.ceil(totalCategories / limit),
                    categories
                };
            } else {
                const categories = await categoriesCollection
                    .find(query)
                    .sort({ createdAt: -1 })
                    .toArray();

                return categories;
            }
        };

        // Do not cache arbitrary search queries or deep/oversized pagination to prevent unbounded cache growth
        const isCacheable = !search && (!page || (page >= 1 && page <= 50)) && (!limit || (limit >= 1 && limit <= 100));
        const cacheKey = `categories_${page || "all"}_${limit || "all"}`;
        const result = isCacheable
            ? await withCache(cacheKey, 300, fetchCategories)
            : await fetchCategories();

        res.send(result);

    } catch (error) {
        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const getSingleCategory = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const categoriesCollection = db.collection("categories");

        const category = await categoriesCollection.findOne(buildIdQuery(id));

        if (!category) {
            return res.status(404).send({ message: "Category not found" });
        }

        res.send(category);

    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const updateCategory = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const categoriesCollection = db.collection("categories");

        const updatePayload = {
            ...req.body,
            ...(req.body.image !== undefined && { image: await processImage(req.body.image, "categories") }),
            updatedAt: new Date()
        };

        const result = await categoriesCollection.updateOne(
            buildIdQuery(id),
            {
                $set: updatePayload
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({ message: "Category not found" });
        }

        invalidateCategoryCaches();
        res.send({ message: "Category updated successfully" });

    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const deleteCategory = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const categoriesCollection = db.collection("categories");

        const existing = await categoriesCollection.findOne(buildIdQuery(id), { projection: { _id: 1, image: 1 } });
        const result = await categoriesCollection.deleteOne(buildIdQuery(id));

        if (result.deletedCount === 0) {
            return res.status(404).send({ message: "Category not found" });
        }

        if (existing?.image) {
            safeDeleteCloudinaryImage(db, existing.image, existing._id).catch(() => {});
        }

        invalidateCategoryCaches();
        res.send({ message: "Category deleted successfully" });

    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

module.exports = {
    createCategory,
    getAllCategories,
    getCategoriesWithCounts,
    getSingleCategory,
    updateCategory,
    deleteCategory
};
