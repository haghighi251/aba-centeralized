import { NextFunction, Request, Response } from "express";

const morgan = require("morgan");

// Todo: It should be sent to the Kafka or to the DB.

interface RequestHandler {
    (req: Request, res: Response, next?: NextFunction): unknown;
}

interface ExpressLike {
    use: (handler: RequestHandler) => void;
}

export const setupLogging = (app: ExpressLike): void => {
        app.use(morgan('combined') as RequestHandler);
}
