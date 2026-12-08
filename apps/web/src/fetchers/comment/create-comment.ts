import { client } from "@kaneo/libs";
import { HttpError } from "@/lib/http-error";
import type { Visibility } from "@/types/task";

export type CreateCommentRequest = {
  taskId: string;
  comment: string;
  visibility?: Visibility;
};

async function createComment({
  taskId,
  comment,
  visibility,
}: CreateCommentRequest) {
  const response = await client.comment[":taskId"].$post({
    param: { taskId },
    json: {
      content: comment,
      ...(visibility ? { visibility } : {}),
    },
  });

  if (!response.ok) {
    throw await HttpError.fromResponse(response);
  }

  const data = await response.json();

  return data;
}

export default createComment;
