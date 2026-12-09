import { ObjectId } from "mongodb";
import { z } from "zod";
import { paperDatabase } from "../paper/database.ts";
import { bcryptHashPattern, hashTerminalPassword, passwordHashPattern, verifyTerminalPassword } from "./password.ts";

export const terminalEmailSchema = z.string().trim().toLowerCase().email().max(254);
export type TerminalUser = { _id: ObjectId; name: string; email: string; passwordHash: string };
const dummyHash = "$2b$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW";

export const terminalUsers = {
  async findByEmail(email: string) {
    return (await paperDatabase()).collection<TerminalUser>("users").findOne({ email }, { maxTimeMS: 8000 });
  },
  async findById(id: string) {
    if (!/^[a-f0-9]{24}$/.test(id)) return null;
    return (await paperDatabase()).collection<TerminalUser>("users").findOne({ _id: new ObjectId(id) }, { maxTimeMS: 8000 });
  },
  async authenticate(email: string, password: string) {
    const collection = (await paperDatabase()).collection<TerminalUser>("users");
    const user = await collection.findOne({ email }, { maxTimeMS: 8000 });
    const matches = await verifyTerminalPassword(password, user?.passwordHash ?? dummyHash);
    if (!user || !matches) return null;
    if (!bcryptHashPattern.test(user.passwordHash) && Buffer.byteLength(password, "utf8") <= 72) {
      const passwordHash = await hashTerminalPassword(password);
      const result = await collection.updateOne({ _id: user._id, passwordHash: user.passwordHash }, { $set: { passwordHash } });
      if (result.matchedCount !== 1) return null;
      user.passwordHash = passwordHash;
    }
    return user;
  },
  async save(email: string, name: string, passwordHash: string, replace: boolean) {
    if (!terminalEmailSchema.safeParse(email).success || !passwordHashPattern.test(passwordHash)) {
      throw new Error("Invalid terminal user details.");
    }
    const collection = (await paperDatabase()).collection<TerminalUser>("users");
    await collection.createIndex({ email: 1 }, { unique: true });
    if (replace) {
      await collection.updateOne({ email }, { $set: { name, passwordHash }, $setOnInsert: { email } }, { upsert: true });
    } else {
      await collection.insertOne({ _id: new ObjectId(), email, name, passwordHash });
    }
  },
};
