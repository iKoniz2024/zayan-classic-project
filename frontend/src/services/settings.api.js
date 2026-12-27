import axiosPublic from "../utils/axiosPublic";
import axiosSecure from "../utils/axiosSecure";

export const getSettings = async () => {
  const { data } = await axiosPublic.get("/settings");
  return data;
};

export const getAdminSettings = async () => {
  const { data } = await axiosSecure.get("/settings");
  return data;
};

export const updateSettings = async (payload) => {
  const { data } = await axiosSecure.patch("/settings", payload);
  return data;
};

export const testMetaCapi = async (payload = {}) => {
  const { data } = await axiosSecure.post("/settings/test-capi", payload);
  return data;
};
