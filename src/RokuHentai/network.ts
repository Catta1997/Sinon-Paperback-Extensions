import { PaperbackInterceptor, type Request, type Response } from "@paperback/types";
import { DOMAIN } from "./models";

export class MainInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    request.headers = {
      ...request.headers,
      referer: DOMAIN,
      "user-agent": await Application.getDefaultUserAgent(),
    };
    return request;
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    return data;
  }
}

export async function makeRequest(request: Request): Promise<string> {
  const [, data] = await Application.scheduleRequest(request);
  return Application.arrayBufferToUTF8String(data);
}
