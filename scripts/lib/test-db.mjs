// First import of every script that may only run on a test database.
import { guard } from "./databases.mjs";

guard();
