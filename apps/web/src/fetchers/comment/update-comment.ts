import { client } from "@kaneo/libs";
import { HttpError } from "@/lib/http-error";
import type { Visibility } from "@/types/task";

export type UpdateCommentRequest = {
  activityId: string;
  comment: string;
  visibility?: Visibility;
};

async function updateComment({
  activityId,
  comment,
  visibility,
}: UpdateCommentRequest) {
  const response = await client.comment[":id"].$put({
    param: { id: activityId },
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

export default updateComment;
