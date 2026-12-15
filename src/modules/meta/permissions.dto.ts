import { ApiProperty } from '@nestjs/swagger';
import { ROLES_BY_ORGANIZATION_TYPE } from '@modules/organizations/organization.constants';

/** Matriz de permisos de la bodega (B-17). */
export class ErpPermissionsDto {
  @ApiProperty({
    description:
      'SHA-256 (hex) de la matriz; el mismo valor que el `ETag`. Cambia solo si cambia un permiso.',
    example: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
  })
  version!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: {
      type: 'array',
      items: { type: 'string', enum: [...ROLES_BY_ORGANIZATION_TYPE.WINERY] },
    },
    description:
      'Acción (`dominio.acción`) → roles de bodega que pueden hacerla. Puede ganar acciones: ignorar las desconocidas.',
    example: {
      'harvest.create': ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'OPERATOR'],
      'tank.treatment': ['OWNER', 'ENOLOGIST'],
    },
  })
  actions!: Record<string, readonly string[]>;
}
