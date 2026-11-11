import type { User } from "@todo-app/shared";
import type { ObjectId } from "mongodb";

import type { UserDocument } from "../../db/collections";

// Built from our own typed document, so the User return type checks the shape
// at compile time. Never includes passwordHash or recovery fields.
export function mapUser(user: UserDocument & { _id: ObjectId }): User {
  return {
    id: user._id.toHexString(),
    email: user.email,
    displayName: user.displayName,
    role: user.role,
  };
}
