import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const MEMBER_INCLUDE = {
  member: {
    select: { id: true, email: true, nickname: true, updatedAt: true },
  },
} as const;

@Injectable()
export class MemberRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findMembersByOwner(ownerId: string) {
    return this.prisma.teamMember.findMany({
      where: { ownerId },
      include: MEMBER_INCLUDE,
      orderBy: { joinedAt: 'desc' },
    });
  }

  async findUserById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  async findUserByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async createUser(data: { email: string; password: string; nickname: string }) {
    return this.prisma.user.create({ data });
  }

  async findTeamMemberByOwnerAndUser(ownerId: string, userId: string) {
    return this.prisma.teamMember.findUnique({
      where: { ownerId_userId: { ownerId, userId } },
    });
  }

  async createTeamMember(data: { ownerId: string; userId: string; role: string }) {
    return this.prisma.teamMember.create({ data });
  }

  async findTeamMemberByIdAndOwner(id: string, ownerId: string) {
    return this.prisma.teamMember.findFirst({
      where: { id, ownerId },
      include: MEMBER_INCLUDE,
    });
  }

  async updateTeamMember(id: string, data: { role?: string; status?: string }) {
    return this.prisma.teamMember.update({
      where: { id },
      data,
      include: MEMBER_INCLUDE,
    });
  }

  async findTeamMemberByIdAndOwnerSimple(id: string, ownerId: string) {
    return this.prisma.teamMember.findFirst({
      where: { id, ownerId },
    });
  }

  async deleteTeamMember(id: string) {
    return this.prisma.teamMember.delete({ where: { id } });
  }
}
