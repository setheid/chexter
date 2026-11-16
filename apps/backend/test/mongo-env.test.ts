import { describe, expect, it } from "vitest";

import { describeMongoTarget } from "../src/config/mongo-env";

describe("describeMongoTarget", () => {
  it("names the database and host without credentials, path or options", () => {
    expect(
      describeMongoTarget({
        MONGODB_URI: "mongodb+srv://admin:s3cr@t@cluster0.example.mongodb.net/other?retryWrites=true",
        MONGODB_DB_NAME: "todo_app_prod",
      }),
    ).toBe("todo_app_prod on cluster0.example.mongodb.net");
  });

  it("keeps every host of a replica-set URI", () => {
    expect(
      describeMongoTarget({ MONGODB_URI: "mongodb://h1:27017,h2:27017/?replicaSet=rs0", MONGODB_DB_NAME: "todo_app" }),
    ).toBe("todo_app on h1:27017,h2:27017");
  });

  it("handles a URI with no credentials", () => {
    expect(describeMongoTarget({ MONGODB_URI: "mongodb://127.0.0.1:27017", MONGODB_DB_NAME: "todo_app" })).toBe(
      "todo_app on 127.0.0.1:27017",
    );
  });
});
