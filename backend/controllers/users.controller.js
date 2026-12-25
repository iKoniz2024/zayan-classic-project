const { getDB } = require("../config/db");
const { ObjectId } = require("mongodb");
const bcrypt = require("bcrypt");

const getAllUsers = async (req, res) => {
    try {
        const db = getDB();

        const usersCollection = db.collection("users");

        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
        const skip = (page - 1) * limit;

        const [totalUsers, users] = await Promise.all([
            usersCollection.countDocuments({}),
            usersCollection
                .find(
                    {},
                    {
                        projection: {
                            password: 0
                        }
                    }
                )
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .toArray()
        ]);

        res.status(200).send({
            totalUsers,
            currentPage: page,
            totalPages: Math.ceil(totalUsers / limit) || 1,
            users
        });

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const getProfile = async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(200).send({ user: null });
        }

        const db = getDB();
        const usersCollection = db.collection("users");

        const user = await usersCollection.findOne(
            {
                _id: new ObjectId(req.user.id)
            },
            {
                projection: {
                    password: 0
                }
            }
        );

        if (!user) {
            return res.status(200).send({ user: null });
        }

        res.send(user);

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

const updateProfile = async (req, res) => {
    try {
        const db = getDB();
        const usersCollection = db.collection("users");

        const updateData = {
            ...req.body,
            updatedAt: new Date()
        };

        const result = await usersCollection.updateOne(
            {
                _id: new ObjectId(req.user.id)
            },
            {
                $set: updateData
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "User not found"
            });
        }

        res.send({
            message: "Profile updated successfully"
        });

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};


const changePassword = async (req, res) => {
    try {
        const { oldPassword, newPassword } = req.body;

        if (!oldPassword || !newPassword) {
            return res.status(400).send({
                message: "Old password and new password are required"
            });
        }

        const db = getDB();
        const usersCollection = db.collection("users");

        const user = await usersCollection.findOne({
            _id: new ObjectId(req.user.id)
        });

        if (!user) {
            return res.status(404).send({
                message: "User not found"
            });
        }

        const isPasswordMatched = await bcrypt.compare(
            oldPassword,
            user.password
        );

        if (!isPasswordMatched) {
            return res.status(401).send({
                message: "Old password is incorrect"
            });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);

        await usersCollection.updateOne(
            {
                _id: new ObjectId(req.user.id)
            },
            {
                $set: {
                    password: hashedPassword,
                    updatedAt: new Date()
                }
            }
        );

        res.send({
            message: "Password changed successfully"
        });

    } catch (error) {
        console.log(error);

        res.status(500).send({
            message: "Internal Server Error"
        });
    }
};

module.exports = {
    getAllUsers,
    getProfile,
    updateProfile,
    changePassword
};