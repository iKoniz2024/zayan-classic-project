const { ObjectId } = require("mongodb");
const { getDB } = require("../config/db");
const { withCache, clearCache } = require("../utils/cache");
const { buildIdQuery } = require("../utils/buildIdQuery");
const { processImage, safeDeleteCloudinaryImage } = require("../utils/imageStorage");

const createBanner = async (req, res) => {
    try {
        const db = getDB();
        const bannersCollection = db.collection("banners");

        const { title, image, link, isActive } = req.body;

        const newBanner = {
            title,
            image: await processImage(image, "banners"),
            link,
            isActive,
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const result = await bannersCollection.insertOne(newBanner);

        clearCache("banners");

        res.status(201).send({
            message: "Banner created successfully",
            insertedId: result.insertedId
        });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getAllBanners = async (req, res) => {
    try {
        const banners = await withCache("banners", 300, async () => {
            const db = getDB();
            const bannersCollection = db.collection("banners");
            return await bannersCollection.find({}).sort({ createdAt: -1 }).toArray();
        });
        res.send(banners);
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const getSingleBanner = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const bannersCollection = db.collection("banners");
        const banner = await bannersCollection.findOne(buildIdQuery(id));
        if (!banner) {
            return res.status(404).send({ message: "Banner not found" });
        }
        res.send(banner);
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const updateBanner = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const bannersCollection = db.collection("banners");
        const updateData = { ...req.body, updatedAt: new Date() };
        if (updateData.image !== undefined) {
            updateData.image = await processImage(updateData.image, "banners");
        }
        const result = await bannersCollection.updateOne(
            buildIdQuery(id),
            { $set: updateData }
        );
        if (result.matchedCount === 0) {
            return res.status(404).send({ message: "Banner not found" });
        }
        clearCache("banners");
        res.send({ message: "Banner updated successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

const deleteBanner = async (req, res) => {
    try {
        const { id } = req.params;
        const db = getDB();
        const bannersCollection = db.collection("banners");
        const existing = await bannersCollection.findOne(buildIdQuery(id), { projection: { _id: 1, image: 1 } });
        const result = await bannersCollection.deleteOne(buildIdQuery(id));
        if (result.deletedCount === 0) {
            return res.status(404).send({ message: "Banner not found" });
        }
        if (existing?.image) {
            safeDeleteCloudinaryImage(db, existing.image, existing._id).catch(() => {});
        }
        clearCache("banners");
        res.send({ message: "Banner deleted successfully" });
    } catch (error) {
        console.log(error);
        res.status(500).send({ message: "Internal Server Error" });
    }
};

module.exports = {
    createBanner, getAllBanners, getSingleBanner, updateBanner, deleteBanner
};
