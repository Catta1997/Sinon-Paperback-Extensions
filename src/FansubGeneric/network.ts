import { PaperbackInterceptor, type Request, type Response } from "@paperback/types";

export class MainInterceptor extends PaperbackInterceptor {
  private readonly base_url: string = "";
  constructor(base_url: string, id: string) {
    super(id);
    this.base_url = base_url;
  }

  override async interceptRequest(request: Request): Promise<Request> {
    request.url = request.url.replace("http://", "https://");
    request.headers = {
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
